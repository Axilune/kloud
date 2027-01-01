import { spawn } from 'node:child_process'
import { createWriteStream, createReadStream } from 'node:fs'
import {
  appendFile,
  mkdir,
  readFile,
  writeFile,
  realpath,
  stat,
  statfs,
  rename,
  rm,
  copyFile,
  open,
  rmdir,
} from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { ConnectorConfig } from './config.js'
import { mayWork, resting } from './activity.js'
import { commandEnvironment, dockerHost, engine } from './deployment-process.js'
import { keepKloudBackup, type KloudBackupJob } from './kloud-backup.js'
import { publicDatabases } from './database-public.js'
import { guard, guestHost, guestNetwork, guestOf, networkOf } from './guest.js'
import {
  databaseContainer,
  databaseEngines,
  databaseImage,
  databaseUpdate,
  restoreProblem,
  type ClickhouseSettings,
  type DatabaseEngine,
} from '@kloud/protocol/databases'
import {
  clearClickhouseLogs,
  clickhouseAnswers,
  clickhouseConfig,
  clickhouseFolder,
  clickhouseLogSizes,
  demandSecrets,
  drivers,
  emptyClickhouse,
  settingFiles,
  type ClickhouseFiles,
  type Contents,
  type Context,
  type Credentials,
  type ExecOptions,
  type Item,
} from './database-engines.js'
import {
  fileChecksum,
  retentionPlan,
  s3Transfer,
  type S3Destination,
  type RetainedPoint,
} from './postgres-storage.js'

interface Transfer {
  parts: number
  checksum: string
}
type Job = {
  id: string
  resource: string
  project: string
  /** Where its private network is now, when that is another project. */
  network?: string
  slug: string
  /** Missing from a Kloud that only knows PostgreSQL. */
  engine?: string
  version: string
  kind: string
  credentials: Credentials
  backup: any
  archive: any
  upload: any
  /** A file that someone uploaded, in parts. */
  transfer?: Transfer | null
  /** Replace everything, or only what the backup holds. */
  all?: boolean
  reconciliation?: { unknown_job: string; unknown_kind: string }
  destination?: any
  /** For ClickHouse. */
  settings?: ClickhouseSettings
  logs?: 'queries' | 'server'
  /** The version to update to. */
  to?: string
  guest?: unknown
}
/** How files travel between a person and this server, through the API. */
export interface JobFiles {
  archive: () => Promise<Uint8Array>
  part: (index: number) => Promise<Uint8Array>
  send: (index: number, content: Uint8Array) => Promise<unknown>
}
const partBytes = 8 * 1024 * 1024
// Nothing is changed by these, so there is nothing to check when one is lost.
const harmless = [
  'logs',
  'tables',
  'inspect',
  'export',
  'test-destination',
  'keep-kloud-backup',
  'log-sizes',
]
const uuidPattern =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
function identifiers(job: Job) {
  const engineName = (job.engine ?? 'postgres') as DatabaseEngine
  if (
    !uuidPattern.test(job.id) ||
    !uuidPattern.test(job.resource) ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(job.project) ||
    !Object.hasOwn(drivers, engineName)
  )
    throw new Error('Invalid database job identity')
  const { label, items } = databaseEngines[engineName]
  const image = databaseImage(engineName, job.version)
  if (!image)
    throw new Error(
      `Update the connector on this server to use ${label} ${job.version}.`,
    )
  const info = { label, items, version: job.version, image }
  return {
    engineName,
    info,
    driver: drivers[engineName],
    container: databaseContainer(engineName, job.resource),
    volume: databaseContainer(engineName, job.resource),
    network: `kloud-db-${networkOf(job)}`,
  }
}
function docker(
  config: ConnectorConfig,
  args: string[],
  signal: AbortSignal,
  options: ExecOptions = {},
) {
  return new Promise<string>((resolveCommand, reject) => {
    const child = spawn(
      'docker',
      ['--host', dockerHost(config.dockerSocket), ...args],
      {
        signal,
        killSignal: 'SIGKILL',
        env: { ...commandEnvironment('docker'), ...options.env },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    )
    let output = '',
      error = '',
      failed = false
    const fail = (e: unknown) => {
      if (!failed) {
        failed = true
        reject(e)
        child.kill('SIGKILL')
      }
    }
    const file = options.output
      ? createWriteStream(options.output, { flags: 'wx', mode: 0o600 })
      : null
    file?.on('error', fail)
    if (file) child.stdout.pipe(file)
    else
      child.stdout.on('data', (chunk: Buffer) => {
        output = (output + chunk.toString()).slice(-4 * 1024 * 1024)
      })
    child.stderr.on('data', (chunk: Buffer) => {
      error = (error + chunk.toString()).slice(-2000)
      if (args[0] === 'logs') output = (output + chunk.toString()).slice(-15000)
    })
    // A command that stops early closes its input; its own error says why.
    child.stdin.on('error', () => {})
    if (options.input) {
      const input = createReadStream(options.input)
      input.on('error', fail)
      input.pipe(child.stdin)
    } else child.stdin.end()
    child.on('error', fail)
    child.on('close', (code) => {
      if (code !== 0) {
        file?.destroy()
        fail(
          new Error(
            Object.values(options.env ?? {}).reduce(
              (text, value) => text.split(value).join('[redacted]'),
              error.trim() || `Docker command failed (${code})`,
            ),
          ),
        )
        return
      }
      if (file) {
        if (file.writableFinished) resolveCommand('')
        else file.once('finish', () => resolveCommand(''))
      } else resolveCommand(output)
    })
  })
}
function contextOf(
  job: Job,
  config: ConnectorConfig,
  signal: AbortSignal,
): Context {
  const { container } = identifiers(job)
  const status = async () =>
    (await engine(config.dockerSocket, 'GET', `/containers/${container}/json`))
      .State
  return {
    container,
    credentials: job.credentials,
    id: job.id,
    signal,
    exec: (command, options = {}) =>
      docker(
        config,
        [
          'exec',
          ...(options.input ? ['--interactive'] : []),
          ...Object.keys(options.env ?? {}).flatMap((name) => ['--env', name]),
          container,
          ...command,
        ],
        signal,
        options,
      ),
    copy: (from, to) =>
      docker(config, ['cp', from, `${container}:${to}`], signal),
    act: (action) =>
      docker(
        config,
        action === 'stop'
          ? ['stop', '--time', '60', container]
          : ['start', container],
        signal,
      ),
    running: async () => {
      const state = await status()
      return state.Running && !state.Restarting
    },
    logs: async () => {
      const { StartedAt } = await status()
      return docker(
        config,
        ['logs', '--tail', '200', '--since', StartedAt, container],
        signal,
      )
    },
  }
}
async function ownedContainer(job: Job, config: ConnectorConfig) {
  const { container } = identifiers(job)
  const data = await engine(
    config.dockerSocket,
    'GET',
    `/containers/${container}/json`,
  )
  if (
    data.Config.Labels?.['kloud.database'] !== job.resource ||
    data.Config.Labels?.['kloud.project'] !== job.project
  )
    throw new Error('Database container ownership does not match this resource')
  return data
}
async function provision(
  job: Job,
  config: ConnectorConfig,
  signal: AbortSignal,
  stage: string,
) {
  const { container, volume, network, info, driver, engineName } =
    identifiers(job)
  demandSecrets(job.credentials)
  try {
    await engine(config.dockerSocket, 'GET', `/containers/${container}/json`)
    throw new Error(
      'Restore/create refuses to adopt or overwrite an existing container',
    )
  } catch (e) {
    if (
      !(e instanceof Error) ||
      !e.message.startsWith('Docker GET failed (404):')
    )
      throw e
  }
  // Named data volumes are never reused by a new operation or deleted on failure.
  try {
    await engine(config.dockerSocket, 'GET', `/volumes/${volume}`)
    throw new Error('Target data volume already exists; choose a new resource')
  } catch (e) {
    if (
      !(e instanceof Error) ||
      !e.message.startsWith('Docker GET failed (404):')
    )
      throw e
  }
  const guest = guestOf(job)
  if (guest) {
    await guestNetwork(config, signal, network, networkOf(job), {
      'kloud.database-network': 'true',
    })
    await guard(config, signal)
  }
  try {
    await engine(config.dockerSocket, 'GET', `/networks/${network}`)
  } catch (e) {
    if (
      !(e instanceof Error) ||
      !e.message.startsWith('Docker GET failed (404):')
    )
      throw e
    if (!guest)
      await engine(config.dockerSocket, 'POST', '/networks/create', {
        Name: network,
        Internal: false,
        Labels: {
          'kloud.project': job.project,
          'kloud.database-network': 'true',
        },
      })
  }
  await docker(config, ['pull', '--quiet', info.image], signal)
  await engine(config.dockerSocket, 'POST', '/volumes/create', {
    Name: volume,
    Labels: { 'kloud.database': job.resource, 'kloud.project': job.project },
  })
  const result = await engine(
    config.dockerSocket,
    'POST',
    `/containers/create?name=${container}`,
    {
      Image: info.image,
      Env: driver.env(job.credentials),
      ...(driver.command ? { Cmd: driver.command } : {}),
      Labels: {
        'kloud.project': job.project,
        'kloud.application': `database-${job.slug}`,
        'kloud.database': job.resource,
      },
      Healthcheck: {
        Test: ['CMD-SHELL', driver.health],
        Interval: 5e9,
        Timeout: 5e9,
        Retries: 12,
      },
      HostConfig: {
        RestartPolicy: { Name: 'unless-stopped' },
        Mounts: [
          {
            Type: 'volume',
            Source: volume,
            Target:
              typeof driver.data === 'function'
                ? driver.data(info.version)
                : driver.data,
          },
        ],
        LogConfig: {
          Type: 'json-file',
          Config: { 'max-size': '10m', 'max-file': '3' },
        },
        ...(guest ? guestHost(guest, network) : {}),
        // ClickHouse starts many threads, which count as processes.
        ...(guest && engineName === 'clickhouse' ? { PidsLimit: 4096 } : {}),
      },
      NetworkingConfig: {
        EndpointsConfig: { [network]: { Aliases: [container] } },
      },
    },
  )
  const context = contextOf(job, config, signal)
  if (driver.settings) {
    const file = join(stage, 'settings')
    await writeFile(
      file,
      driver.settings.text(job.credentials, guest?.memory_mb ?? null),
      { mode: 0o644 },
    )
    await context.copy(file, driver.settings.path)
    await rm(file)
  }
  await engine(config.dockerSocket, 'POST', `/containers/${result.Id}/start`)
  const deadline = Date.now() + 180000
  while (Date.now() < deadline) {
    signal.throwIfAborted()
    const data = await ownedContainer(job, config)
    if (data.State.Health?.Status === 'healthy') break
    if (!data.State.Running) throw new Error(`${info.label} did not start`)
    await delay(1000, undefined, { signal })
  }
  const healthy = await ownedContainer(job, config)
  if (healthy.State.Health?.Status !== 'healthy')
    throw new Error(`${info.label} readiness timed out`)
  while (driver.ready && !(await driver.ready(context))) {
    if (Date.now() > deadline)
      throw new Error(`${info.label} readiness timed out`)
    await delay(500, undefined, { signal })
  }
  await driver.prepare?.(context)
}
const oldName = (container: string) => `${container}-before-update`
const absent = (error: unknown) =>
  error instanceof Error && error.message.startsWith('Docker GET failed (404):')
/** Goes back to the container from before an update that did not finish. */
async function undoUpdate(
  job: Job,
  config: ConnectorConfig,
  signal: AbortSignal,
) {
  const { container } = identifiers(job)
  const find = (name: string) =>
    engine(config.dockerSocket, 'GET', `/containers/${name}/json`).catch(
      (error) => {
        if (absent(error)) return undefined
        throw error
      },
    )
  const old = await find(oldName(container))
  if (!old) return
  if (old.Config.Labels?.['kloud.database'] !== job.resource)
    throw new Error('Database container ownership does not match this resource')
  if (await find(container)) {
    await ownedContainer(job, config)
    await docker(config, ['rm', '--force', container], signal)
  }
  await docker(config, ['rename', oldName(container), container], signal)
  await docker(config, ['start', container], signal)
}
/**
 * The same database in a container of a newer version. The old container stays
 * until the new one works, and both use the same volume, one after the other.
 */
async function update(
  job: Job,
  config: ConnectorConfig,
  stage: string,
  signal: AbortSignal,
) {
  const { container, driver, engineName, info } = identifiers(job)
  if (!job.to || databaseUpdate(engineName, job.version) !== job.to)
    throw new Error('This version cannot use the data of the one before it')
  const image = databaseImage(engineName, job.to)!
  await undoUpdate(job, config, signal)
  const done = { state: 'succeeded', result: { version: job.to } }
  const old = await ownedContainer(job, config)
  if (old.Config.Image === image) return done
  await docker(config, ['pull', '--quiet', image], signal)
  const before = await engine(
    config.dockerSocket,
    'GET',
    `/images/${old.Image}/json`,
  )
  const files: { path: string; copy: string }[] = []
  for (const [index, path] of settingFiles.entries()) {
    const copy = join(stage, `setting-${index}`)
    try {
      await docker(config, ['cp', `${container}:${path}`, copy], signal)
      files.push({ path, copy })
    } catch (error) {
      if (!/could not find the file|no such file/i.test(String(error)))
        throw error
    }
  }
  const networks = Object.entries<any>(old.NetworkSettings.Networks ?? {})
  const endpoint = (network: any) => ({
    Aliases: [
      ...new Set([
        container,
        ...(network.Aliases ?? []).filter(
          (name: string) => name !== old.Id.slice(0, 12),
        ),
      ]),
    ],
  })
  const context = contextOf(job, config, signal)
  await docker(config, ['stop', '--time', '120', container], signal)
  try {
    await docker(config, ['rename', container, oldName(container)], signal)
    const [first, ...others] = networks
    const made = await engine(
      config.dockerSocket,
      'POST',
      `/containers/create?name=${container}`,
      {
        Image: image,
        // What the old image set describes the old version.
        Env: old.Config.Env.filter(
          (entry: string) => !(before.Config.Env ?? []).includes(entry),
        ),
        ...(driver.command ? { Cmd: driver.command } : {}),
        Labels: Object.fromEntries(
          Object.entries(old.Config.Labels ?? {}).filter(([name]) =>
            name.startsWith('kloud.'),
          ),
        ),
        Healthcheck: old.Config.Healthcheck,
        HostConfig: old.HostConfig,
        ...(first
          ? {
              NetworkingConfig: {
                EndpointsConfig: { [first[0]]: endpoint(first[1]) },
              },
            }
          : {}),
      },
    )
    for (const [name, network] of others)
      await engine(
        config.dockerSocket,
        'POST',
        `/networks/${encodeURIComponent(name)}/connect`,
        { Container: made.Id, EndpointConfig: endpoint(network) },
      )
    for (const { path, copy } of files) await context.copy(copy, path)
    await docker(config, ['start', container], signal)
    const deadline = Date.now() + 300000
    while (true) {
      const { State } = await ownedContainer(job, config)
      if (
        State.Health?.Status === 'healthy' &&
        (!driver.ready || (await driver.ready(context)))
      )
        break
      if (!State.Running || Date.now() > deadline)
        throw new Error(`${info.label} ${job.to} did not start`)
      await delay(1000, undefined, { signal })
    }
  } catch (error) {
    const back = AbortSignal.timeout(120000)
    const text = error instanceof Error ? error.message : 'The update failed'
    try {
      await undoUpdate(job, config, back)
      // Nothing was renamed yet when stopping or renaming failed.
      await docker(config, ['start', container], back)
    } catch {
      throw new Error(
        `${text}. Going back to ${job.version} failed too, look at the server.`,
      )
    }
    throw new Error(`${text}. It runs ${job.version} again.`)
  }
  await docker(config, ['rm', oldName(container)], signal)
  let log = ''
  try {
    await driver.updated?.(context)
  } catch (error) {
    log = `The update worked. Some indexes could not be built again: ${error instanceof Error ? error.message : ''}`
  }
  if (!old.State.Running) await context.act('stop')
  return { ...done, log }
}
/** Uses other settings, or the old ones again when it does not start. */
async function configure(
  job: Job,
  config: ConnectorConfig,
  stage: string,
  signal: AbortSignal,
) {
  const { container } = identifiers(job)
  const context = contextOf(job, config, signal)
  const wanted = clickhouseConfig(job.settings!)
  const before = { ...emptyClickhouse }
  const names = Object.keys(before) as (keyof ClickhouseFiles)[]
  for (const name of names) {
    const path = join(stage, `before-${name}`)
    try {
      await docker(
        config,
        ['cp', `${container}:${clickhouseFolder}/${name}`, path],
        signal,
      )
    } catch (error) {
      // Not there before the first time. Anything else has to stop this here.
      if (/could not find the file|no such file/i.test(String(error))) continue
      throw error
    }
    before[name] = await readFile(path, 'utf8')
  }
  const use = async (files: ClickhouseFiles) => {
    for (const name of names) {
      const path = join(stage, name)
      await writeFile(path, files[name], { mode: 0o644 })
      await context.copy(path, `${clickhouseFolder}/${name}`)
    }
    await docker(config, ['restart', '--time', '60', container], signal)
    const since = (await ownedContainer(job, config)).RestartCount
    const deadline = Date.now() + 180000
    while (Date.now() < deadline) {
      const now = await ownedContainer(job, config)
      if (!now.State.Running || now.RestartCount > since) return false
      if (await clickhouseAnswers(context)) return true
      await delay(1000, undefined, { signal })
    }
    return false
  }
  if (!(await use(wanted))) {
    const last = (text: string, pattern: RegExp) =>
      [...text.matchAll(pattern)]
        .at(-1)?.[1]
        ?.replace(/, Stack trace.*$| \(version .*$/, '')
        .slice(0, 600)
    // Files that it cannot read are in its output, everything else is in a
    // file of its own.
    const errors = join(stage, 'errors')
    const reason =
      last(
        await docker(config, ['logs', '--tail', '60', container], signal).catch(
          () => '',
        ),
        /Poco::Exception\..*?Exception: ([^\n]+)/g,
      ) ??
      (await docker(
        config,
        [
          'cp',
          `${container}:/var/log/clickhouse-server/clickhouse-server.err.log`,
          errors,
        ],
        signal,
      )
        .then(() => readFile(errors, 'utf8'))
        .then(
          (text) => last(text, /DB::Exception: ([^\n]+)/g),
          () => undefined,
        ))
    const back = await use(before)
    throw new Error(
      `ClickHouse does not start with these settings. ${back ? 'The old ones are used again.' : 'It did not start with the old ones either, look at its log.'}${reason ? ` It said: ${reason}` : ''}`,
    )
  }
  return {
    state: 'succeeded',
    result: { logs: await clickhouseLogSizes(context) },
  }
}
async function stopFailedTarget(job: Job, config: ConnectorConfig) {
  try {
    const data = await ownedContainer(job, config)
    if (data.State.Running)
      await engine(
        config.dockerSocket,
        'POST',
        `/containers/${data.Id}/stop?t=10`,
      )
  } catch {}
}
/** Says what a file holds, and refuses one that this database cannot take. */
async function examine(
  job: Job,
  config: ConnectorConfig,
  path: string,
  signal: AbortSignal,
): Promise<Contents> {
  const { driver, engineName } = identifiers(job)
  const contents = await driver.inspect(contextOf(job, config, signal), path)
  const problem = restoreProblem(engineName, contents, job.version)
  if (problem) throw new Error(problem)
  return contents
}
/** Fills a new database. Its container is stopped and kept when that fails. */
async function restoreNew(
  job: Job,
  config: ConnectorConfig,
  path: string,
  signal: AbortSignal,
  stage: string,
) {
  const { driver } = identifiers(job)
  await provision(job, config, signal, stage)
  try {
    const contents = await examine(job, config, path, signal)
    await driver.restore(contextOf(job, config, signal), path, {
      all: true,
      contents,
    })
    return { sourceVersion: contents.version, items: names(contents.items) }
  } catch (e) {
    await stopFailedTarget(job, config)
    throw e
  }
}
// Long lists are only shown, so a part of them will do.
const names = (items: string[] | null) => items?.slice(0, 1000) ?? null
async function diskDirectory(root: string, policy: string) {
  if (!uuidPattern.test(policy))
    throw new Error('Invalid backup policy identity')
  const allowed = process.env.BACKUP_DISK_ROOT
  if (!allowed)
    throw new Error(
      'Set administrator-controlled BACKUP_DISK_ROOT before using disk backups',
    )
  const base = await realpath(allowed),
    // Empty for the folder that the connector itself keeps for backups.
    target = await realpath(root || allowed)
  const rel = relative(base, target)
  if (rel === '..' || rel.startsWith('../') || isAbsolute(rel))
    throw new Error('Backup destination escapes BACKUP_DISK_ROOT')
  const directory = join(target, 'kloud', policy)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const actual = await realpath(directory),
    containment = relative(target, actual)
  if (
    containment === '..' ||
    containment.startsWith('../') ||
    isAbsolute(containment)
  )
    throw new Error('Backup directory symlink escapes destination')
  return actual
}
/** Writes a backup to `path` and describes it. */
async function dump(
  job: Job,
  config: ConnectorConfig,
  path: string,
  signal: AbortSignal,
  wanted: string[] | null,
) {
  const { driver, info, engineName } = identifiers(job)
  await ownedContainer(job, config)
  const context = contextOf(job, config, signal)
  const found = driver.items ? await driver.items(context) : null
  if (wanted) {
    if (!found)
      throw new Error(`${info.label} can only be backed up as a whole`)
    const missing = wanted.filter(
      (name) =>
        name.startsWith('-') || !found.some((item) => item.name === name),
    )
    if (missing.length)
      throw new Error(
        `Not in the database any more: ${missing.slice(0, 5).join(', ')}. Choose the ${info.items} of this backup again.`,
      )
  }
  const estimated = wanted
    ? found!
        .filter((item) => wanted.includes(item.name))
        .reduce((total, item) => total + item.bytes, 0)
    : await driver.size(context)
  const stage = await statfs(resolve(path, '..'))
  if (stage.bavail * stage.bsize < estimated + 64 * 1024 * 1024)
    throw new Error('Insufficient temporary staging space for database backup')
  await driver.dump(context, path, wanted)
  // A file that cannot be read back is no backup.
  const contents = await driver.inspect(context, path)
  return {
    empty: found ? !found.length : false,
    size: (await stat(path)).size,
    checksum: await fileChecksum(path),
    engine: engineName,
    sourceVersion: info.version,
    ...(contents.format
      ? { rdb: contents.format, native: contents.native }
      : {}),
    partial: !!wanted,
    items: names(wanted ?? found?.map((item) => item.name) ?? null),
  }
}
async function backup(
  job: Job,
  config: ConnectorConfig,
  path: string,
  signal: AbortSignal,
) {
  const { empty: _, ...about } = await dump(
    job,
    config,
    path,
    signal,
    job.backup.tables ?? null,
  )
  const { artifacts, pruned } = await store(job, path, signal, about)
  const completed = artifacts.filter((a) => a.state === 'complete').length
  return {
    state:
      completed === artifacts.length
        ? 'succeeded'
        : completed
          ? 'partial'
          : 'failed',
    log: artifacts
      .filter((a) => a.state !== 'complete')
      .map((a) => a.metadata.error)
      .join('\n'),
    result: about,
    artifacts,
    pruned,
  }
}
/** Keeps a finished backup in each of the places that `job.backup` names. */
async function store(
  job: Job,
  path: string,
  signal: AbortSignal,
  about: { size: number; checksum: string },
) {
  const { size, checksum } = about
  const artifacts: any[] = [],
    pruned: string[] = []
  for (const destination of job.backup.destinations) {
    const metadata: any = {
      ...about,
      kind: destination.config.kind,
      policy: job.backup.id,
      job: job.id,
    }
    try {
      const points = destination.points as RetainedPoint[]
      // Never prune protected restore points to force a new backup under its cap.
      const plan = retentionPlan(
        points,
        size,
        destination.maxBytes,
        destination.minimumPoints,
        destination.keep,
      )
      if (destination.config.kind === 'disk') {
        const directory = await diskDirectory(
            destination.config.root,
            job.backup.id,
          ),
          free = await statfs(directory)
        if (free.bavail * free.bsize < size + destination.reserveBytes)
          throw new Error(
            'Insufficient destination space including free-space reserve; no protected points were removed',
          )
        const temporary = join(directory, `${job.id}.partial`),
          complete = join(directory, `${job.id}.dump`)
        await new Promise<void>((ok, fail) => {
          const input = createReadStream(path),
            output = createWriteStream(temporary, { flags: 'wx', mode: 0o600 })
          input.on('error', fail)
          output.on('error', fail)
          output.on('finish', ok)
          input.pipe(output)
        })
        if ((await fileChecksum(temporary)) !== checksum) {
          await rm(temporary, { force: true })
          throw new Error('Backup checksum verification failed')
        }
        metadata.path = complete
        await rename(temporary, complete)
        for (const point of plan) {
          const p = point.metadata.path
          if (
            !p ||
            resolve(p) !==
              join(directory, `${point.metadata.job ?? point.id}.dump`)
          )
            continue
          await rm(p)
          pruned.push(point.id)
        }
      } else {
        const s3 = destination.config as S3Destination,
          key =
            `${s3.prefix.replace(/\/$/, '')}/${job.backup.id}/${job.id}.dump`.replace(
              /^\//,
              '',
            )
        metadata.key = key
        await s3Transfer(s3, 'PUT', key, path, signal, checksum)
        // S3's successful durable PUT and content length are separately verified before manifest completion.
        const remote = await s3Transfer(s3, 'HEAD', key, undefined, signal)
        if (
          Number(remote['content-length']) !== size ||
          remote['x-amz-meta-sha256'] !== checksum
        )
          throw new Error('Uploaded S3 archive metadata verification failed')
        for (const point of plan) {
          const key = point.metadata.key
          if (
            !key ||
            !key.startsWith(
              `${s3.prefix.replace(/\/$/, '')}/${job.backup.id}/`.replace(
                /^\//,
                '',
              ),
            )
          )
            continue
          await s3Transfer(s3, 'DELETE', key, undefined, signal)
          pruned.push(point.id)
        }
      }
      artifacts.push({
        destination: destination.destination,
        state: 'complete',
        metadata,
      })
    } catch (e) {
      if (destination.config.kind === 'disk') {
        try {
          const directory = await diskDirectory(
            destination.config.root,
            job.backup.id,
          )
          await rm(join(directory, `${job.id}.partial`), { force: true })
        } catch {}
      }
      artifacts.push({
        destination: destination.destination,
        state: 'failed',
        metadata: {
          ...metadata,
          error: e instanceof Error ? e.message : 'Destination failed',
        },
      })
    }
  }
  return { artifacts, pruned }
}
const s3Key = (archive: any) => {
  const prefix =
    `${archive.destination.prefix.replace(/\/$/, '')}/${archive.policy}/`.replace(
      /^\//,
      '',
    )
  if (!archive.key?.startsWith(prefix))
    throw new Error('Backup key is not owned by this policy')
  return archive.key as string
}
const diskPath = async (archive: any) => {
  const directory = await diskDirectory(
    archive.destination.root,
    archive.policy,
  )
  if (
    !uuidPattern.test(archive.job) ||
    resolve(archive.path) !== join(directory, `${archive.job}.dump`)
  )
    throw new Error('Backup path is not owned by this policy')
  return archive.path as string
}
/** Brings the backup that a job is about to `path`. */
async function collect(
  job: Job,
  path: string,
  signal: AbortSignal,
  files: JobFiles,
) {
  let checksum: string
  if (job.transfer) {
    checksum = job.transfer.checksum
    for (let index = 0; index < job.transfer.parts; index++)
      await appendFile(path, await files.part(index), { mode: 0o600 })
  } else if (job.kind === 'import') {
    checksum = job.upload.checksum
    await writeFile(path, await files.archive(), { flag: 'wx', mode: 0o600 })
  } else {
    checksum = job.archive.checksum
    const available = await statfs(resolve(path, '..'))
    if (
      available.bavail * available.bsize <
      job.archive.size + 64 * 1024 * 1024
    )
      throw new Error('Insufficient restore staging space')
    if (job.archive.kind === 'disk')
      await copyFile(await diskPath(job.archive), path, 1)
    else
      await s3Transfer(
        job.archive.destination,
        'GET',
        s3Key(job.archive),
        path,
        signal,
      )
  }
  if ((await fileChecksum(path)) !== checksum)
    throw new Error('The backup file changed on its way here. Try it again.')
}
/** Restores into a database that is in use, with a way back. */
async function replace(
  job: Job,
  config: ConnectorConfig,
  stage: string,
  path: string,
  signal: AbortSignal,
) {
  const { driver } = identifiers(job)
  const context = contextOf(job, config, signal)
  const contents = await examine(job, config, path, signal)
  const before = join(stage, 'before')
  const { empty, ...about } = await dump(job, config, before, signal, null)
  // Kept as a restore point, so the person can also undo a good restore.
  const kept = empty
    ? { artifacts: [], pruned: [] }
    : await store(job, before, signal, {
        ...about,
        before_restore: true,
      } as any)
  const lost = kept.artifacts.find((item) => item.state !== 'complete')
  if (lost)
    throw new Error(
      `Nothing was changed, because the current data could not be saved first: ${lost.metadata.error}`,
    )
  try {
    await driver.restore(context, path, { all: job.all !== false, contents })
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Restore failed'
    if (!driver.atomic)
      try {
        // The time for the restore may be over, but not for the way back.
        const again = contextOf(
          job,
          config,
          AbortSignal.timeout(30 * 60 * 1000),
        )
        await driver.restore(again, before, {
          all: true,
          contents: await driver.inspect(again, before),
        })
      } catch {
        return {
          state: 'failed',
          log: `${reason}\nThe old data could not be put back either.${empty ? '' : ' It is kept as a restore point from before this restore.'}`,
          result: {},
          ...kept,
        }
      }
    return {
      state: 'failed',
      log: `${reason}\nThe data from before is back.`,
      result: {},
      ...kept,
    }
  }
  return {
    state: 'succeeded',
    result: { sourceVersion: contents.version, items: names(contents.items) },
    ...kept,
  }
}
/** Sends a backup to the API in parts, for a person to download. */
async function exportArchive(path: string, files: JobFiles) {
  const file = await open(path, 'r')
  let parts = 0
  try {
    for (;;) {
      const bytes = Buffer.alloc(partBytes)
      const { bytesRead } = await file.read(bytes, 0, partBytes, null)
      if (!bytesRead) break
      await files.send(parts++, bytes.subarray(0, bytesRead))
    }
  } finally {
    await file.close()
  }
  return { parts }
}
const tools =
  /\b(?:pg_dump|pg_restore|mysqldump|mariadb-dump|mongodump|mongorestore|clickhouse-client|(?:redis|valkey|keydb)-cli --rdb)\b/
/** Whether a backup or restore of a lost job is still at work. */
async function working(config: ConnectorConfig, container: string) {
  const { Processes } = await engine(
    config.dockerSocket,
    'GET',
    `/containers/${container}/top?ps_args=${encodeURIComponent('-eo pid,args')}`,
  )
  return (Processes as string[][]).some((line) => tools.test(line.join(' ')))
}
export async function executeDatabaseJob(
  job: Job,
  config: ConnectorConfig,
  signal: AbortSignal,
  files: JobFiles,
) {
  if (job.kind === 'keep-kloud-backup')
    return keepKloudBackup(job as unknown as KloudBackupJob, files)
  const { container, driver, info } = identifiers(job)
  const stage = resolve(
    process.env.BACKUP_STAGING_ROOT ??
      join(config.deploymentsDir, 'database-staging'),
    job.id,
  )
  await mkdir(stage, { recursive: true, mode: 0o700 })
  const archive = join(stage, 'archive.dump')
  try {
    if (job.kind === 'reconcile') {
      if (job.reconciliation?.unknown_kind === 'update')
        await undoUpdate(job, config, signal)
      if (
        !job.reconciliation ||
        !uuidPattern.test(job.reconciliation.unknown_job)
      )
        throw new Error('Invalid reconciliation target')
      let actual: any
      try {
        actual = await ownedContainer(job, config)
      } catch (e) {
        if (
          e instanceof Error &&
          e.message.startsWith('Docker GET failed (404):')
        )
          return {
            state: 'succeeded',
            result: {
              quiescent: true,
              container_exists: false,
              running: false,
            },
          }
        throw e
      }
      if (actual.State.Running) {
        if (actual.State.Health?.Status !== 'healthy')
          throw new Error(
            'Database startup or health is unresolved; inspect the host before releasing the pause',
          )
        if (await working(config, container))
          throw new Error(
            'A backup or restore is still running in the database; the pause is retained',
          )
        if (
          ['create', 'restore', 'import'].includes(
            job.reconciliation.unknown_kind,
          )
        )
          await engine(
            config.dockerSocket,
            'POST',
            `/containers/${container}/stop?t=10`,
          )
      }
      const final = await ownedContainer(job, config)
      return {
        state: 'succeeded',
        result: {
          quiescent: true,
          container_exists: true,
          running: !!final.State.Running,
          previous_operation:
            'failed after explicit inspection; never automatically repeated',
        },
      }
    }
    if (job.kind === 'test-destination') {
      if (!job.destination) throw new Error('Destination unavailable')
      const contents = Buffer.from(`kloud-backup-test-${job.id}`)
      await writeFile(archive, contents, { flag: 'wx', mode: 0o600 })
      const checksum = await fileChecksum(archive)
      if (job.destination.kind === 'disk') {
        const directory = await diskDirectory(job.destination.root, job.id),
          test = join(directory, 'connection-test')
        try {
          await writeFile(test, contents, { flag: 'wx', mode: 0o600 })
          if ((await fileChecksum(test)) !== checksum)
            throw new Error('Disk destination readback failed')
        } finally {
          await rm(test, { force: true })
          await rmdir(directory).catch(() => {})
        }
      } else {
        const s3 = job.destination as S3Destination,
          key = `${s3.prefix.replace(/\/$/, '')}/tests/${job.id}`.replace(
            /^\//,
            '',
          )
        try {
          await s3Transfer(s3, 'PUT', key, archive, signal, checksum)
          const download = join(stage, 'test-readback')
          await s3Transfer(s3, 'GET', key, download, signal)
          if ((await fileChecksum(download)) !== checksum)
            throw new Error('S3 destination readback failed')
        } finally {
          await s3Transfer(s3, 'DELETE', key, undefined, signal).catch(() => {})
        }
      }
      return {
        state: 'succeeded',
        result: { destination: 'write/read/delete verified' },
      }
    }
    if (job.kind === 'create') {
      await provision(job, config, signal, stage)
      return { state: 'succeeded', result: { container, private: true } }
    }
    if (job.kind === 'backup') return await backup(job, config, archive, signal)
    if (job.kind === 'import' || job.kind === 'restore') {
      await collect(job, archive, signal, files)
      return {
        state: 'succeeded',
        result: await restoreNew(job, config, archive, signal, stage),
      }
    }
    if (job.kind === 'export') {
      await collect(job, archive, signal, files)
      return { state: 'succeeded', result: await exportArchive(archive, files) }
    }
    if (job.kind === 'delete-archive') {
      if (job.archive.kind === 'disk')
        await rm(await diskPath(job.archive), { force: true })
      else
        await s3Transfer(
          job.archive.destination,
          'DELETE',
          s3Key(job.archive),
          undefined,
          signal,
        )
      return { state: 'succeeded', result: {} }
    }
    if (job.kind === 'update') return await update(job, config, stage, signal)
    const data = await ownedContainer(job, config)
    if (['tables', 'inspect', 'replace'].includes(job.kind)) {
      if (!data.State.Running)
        throw new Error('Start the database first, it is stopped')
      const items = async (): Promise<Item[] | null> =>
        (await driver.items?.(contextOf(job, config, signal)))?.slice(
          0,
          5000,
        ) ?? null
      if (job.kind === 'tables')
        return { state: 'succeeded', result: { items: await items() } }
      await collect(job, archive, signal, files)
      if (job.kind === 'replace')
        return await replace(job, config, stage, archive, signal)
      const contents = await examine(job, config, archive, signal)
      return {
        state: 'succeeded',
        result: {
          source: {
            engine: contents.engine,
            version: contents.version ?? null,
            items: names(contents.items),
          },
          current: await items(),
          bytes: await driver.size(contextOf(job, config, signal)),
        },
      }
    }
    if (['configure', 'log-sizes', 'clear-logs'].includes(job.kind)) {
      if (job.engine !== 'clickhouse')
        throw new Error('Only ClickHouse has these settings')
      if (!data.State.Running)
        throw new Error('Start the database first, it is stopped')
      if (job.kind === 'configure')
        return await configure(job, config, stage, signal)
      const context = contextOf(job, config, signal)
      if (job.kind === 'clear-logs')
        await clearClickhouseLogs(context, job.logs!)
      return {
        state: 'succeeded',
        result: { logs: await clickhouseLogSizes(context) },
      }
    }
    if (job.kind === 'logs')
      return {
        state: 'succeeded',
        result: {},
        log: (
          await docker(config, ['logs', '--tail', '100', container], signal)
        ).slice(-15000),
      }
    const action = job.kind
    // A job from a newer Kloud must not be mistaken for one of these.
    if (!['start', 'stop', 'restart'].includes(action))
      throw new Error('Update the connector on this server to do this')
    await engine(
      config.dockerSocket,
      'POST',
      `/containers/${container}/${action}${action === 'start' ? '' : '?t=60'}`,
    )
    return { state: 'succeeded', result: { container } }
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
export async function databaseWorker(
  config: ConnectorConfig,
  signal: AbortSignal,
) {
  const request = async (path: string, body?: unknown, timeout = 30000) => {
    const bytes = body instanceof Uint8Array
    const response = await fetch(
      new URL(`connectors/recovery/${path}`, config.apiUrl),
      {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          authorization: `Bearer ${config.token}`,
          'content-type': bytes
            ? 'application/octet-stream'
            : 'application/json',
        },
        body:
          body === undefined
            ? undefined
            : bytes
              ? (body as Uint8Array<ArrayBuffer>)
              : JSON.stringify(body),
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
      },
    )
    if (!response.ok)
      throw new Error(`Recovery API returned ${response.status}`)
    return response
  }
  const download = async (path: string) =>
    new Uint8Array(await (await request(path, undefined, 180000)).arrayBuffer())
  void publicDatabases(config, signal, async (reports) =>
    (await request('sync', { reports })).json(),
  )
  while (!signal.aborted) {
    try {
      const { job } = mayWork('databases')
        ? ((await (await request('claim', {})).json()) as { job: Job | null })
        : { job: null }
      if (job) {
        let result: any
        try {
          result = await executeDatabaseJob(
            job,
            config,
            AbortSignal.any([signal, AbortSignal.timeout(60 * 60 * 1000)]),
            {
              archive: () => download(`${job.id}/archive`),
              part: (index) => download(`${job.id}/parts/${index}`),
              send: (index, content) =>
                request(`${job.id}/parts/${index}`, content, 180000),
            },
          )
        } catch (e) {
          const error =
            e instanceof Error ? e.message : 'Database operation failed'
          const uncertain =
            !harmless.includes(job.kind) &&
            (signal.aborted ||
              /timed out|aborted|signal|Docker.*failed \((?:5\d\d|undefined)/i.test(
                error,
              ))
          result = {
            state: uncertain ? 'unknown' : 'failed',
            result: {},
            log: error,
          }
          if (['create', 'restore', 'import'].includes(job.kind) && !uncertain)
            await stopFailedTarget(job, config)
        }
        for (const value of Object.values(job.credentials))
          if (typeof value === 'string' && value.length > 4) {
            result.log = (result.log ?? '').split(value).join('[redacted]')
          }
        // Retrying only the idempotent result acknowledgement, never the database operation.
        for (let attempt = 0; attempt < 5; attempt++) {
          try {
            await request(`${job.id}/result`, {
              log: '',
              artifacts: [],
              pruned: [],
              ...result,
            })
            break
          } catch (e) {
            if (attempt === 4) throw e
            await delay(2000, undefined, { signal })
          }
        }
      }
    } catch (e) {
      if (!signal.aborted)
        console.error(
          'Database worker unavailable:',
          e instanceof Error ? e.message : 'Unavailable',
        )
    }
    resting('databases')
    await delay(2000, undefined, { signal }).catch(() => {})
  }
}
