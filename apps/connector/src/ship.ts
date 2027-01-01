/**
 * Takes an app or database to another server: the exact image, its storage and
 * its containers. Files go through the API, so the servers need no connection
 * between each other.
 */
import { spawn } from 'node:child_process'
import { createHash, type Hash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { gunzipSync, gzipSync } from 'node:zlib'
import {
  shipParts,
  shipSchema,
  type Ship,
  type Shipment,
  type ShipPayload,
} from '@kloud/protocol/ship'
import { shipCertificate } from './certificates.js'
import type { ConnectorConfig } from './config.js'
import { settingFiles } from './database-engines.js'
import { commandEnvironment, dockerHost } from './deployment-process.js'
import { guard, guestHost, guestNetwork } from './guest.js'
import { roundsDone } from './handover.js'
import { dockerTools } from './mesh.js'
import { unsafeFor } from './move.js'

interface Transfer {
  state: 'running' | 'done' | 'failed'
  error?: string
  bytes: number
  ended?: number
}
const transfers = new Map<string, Transfer>()
/** What the other side has of each volume, for the second copy. */
const copied = new Map<string, Buffer>()
const received = new Set<string>()
const hours = 12 * 60 * 60 * 1000

export async function shipApp(config: ConnectorConfig, raw: unknown) {
  const ship = shipSchema.parse(raw)
  const signal = AbortSignal.timeout(170000)
  const tools = dockerTools(config, config.deploymentsDir, signal)
  switch (ship.action) {
    case 'ship-inspect':
      return inspect(tools, ship)
    case 'ship-check':
      return check(tools, ship.shipment, ship.replace)
    case 'ship-send':
    case 'ship-receive':
      return start(config, ship)
    case 'ship-status': {
      const found = transfers.get(ship.transfer)
      return (
        found ?? {
          state: 'failed',
          error: 'The server started again during the copy',
        }
      )
    }
    case 'ship-rounds':
      // One that applies what is new, and one that reports it.
      await roundsDone(20000)
      await roundsDone(20000)
      return { ok: true }
    case 'ship-create':
      return create(config, signal, ship)
    case 'ship-stop':
      for (const id of ship.containers) {
        const item = await tools.find(`/containers/${id}/json`)
        // Otherwise Docker starts it again with the server, next to the new one.
        if (item?.HostConfig.RestartPolicy?.Name === 'always')
          await tools.run(['update', '--restart', 'unless-stopped', id])
        if (item) await tools.run(['stop', '--time', '30', id], 100000)
      }
      return { ok: true }
    case 'ship-start':
      for (const id of ship.containers) await tools.run(['start', id])
      return { ok: true }
    case 'ship-health':
      return health(tools, ship.containers)
    case 'ship-certificate':
      return shipCertificate(config, ship.hostname, ship.files)
    case 'ship-remove':
      return remove(tools, ship)
  }
}
type Tools = ReturnType<typeof dockerTools>

async function readSettings({ run }: Tools, container: string) {
  const folder = await mkdtemp(join(tmpdir(), 'kloud-settings-'))
  const files: { path: string; content: string }[] = []
  try {
    for (const path of settingFiles) {
      const copy = join(folder, 'file')
      try {
        await run(['cp', `${container}:${path}`, copy])
      } catch (error) {
        // Each type of database has only some of these.
        if (/could not find the file|no such file/i.test(String(error)))
          continue
        throw error
      }
      files.push({ path, content: await readFile(copy, 'utf8') })
    }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
  return files
}
async function writeSettings(
  { run }: Tools,
  container: string,
  files: { path: string; content: string }[],
) {
  const folder = await mkdtemp(join(tmpdir(), 'kloud-settings-'))
  try {
    for (const { path, content } of files) {
      if (!settingFiles.includes(path)) continue
      const copy = join(folder, 'file')
      await writeFile(copy, content, { mode: 0o644 })
      await run(['cp', copy, `${container}:${path}`])
    }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

async function inspect(
  tools: Tools,
  ship: Extract<Ship, { action: 'ship-inspect' }>,
): Promise<Shipment> {
  const { call, find } = tools
  const labels = ship.database
    ? { 'kloud.database': ship.database }
    : {
        'kloud.project': ship.project,
        'kloud.application': ship.application,
      }
  const all = (await call('GET', '/containers/json?all=true')) as any[]
  const mine = all.filter(
    (item) =>
      item.Labels?.['kloud.internal'] !== 'true' &&
      Object.entries(labels).every(
        ([key, value]) => item.Labels?.[key] === value,
      ),
  )
  const problems: string[] = []
  const containers: Shipment['containers'] = []
  const networks = new Map<string, Shipment['networks'][number]>()
  const volumes = new Map<string, Shipment['volumes'][number]>()
  const sizes = new Map<string, number>(
    (
      (await call('GET', '/system/df?type=volume').catch(() => undefined))
        ?.Volumes ?? []
    ).map((item: any) => [item.Name, item.UsageData?.Size ?? null]),
  )
  // Docker lists the newest first. They start in the order they were made.
  for (const { Id } of [...mine].reverse()) {
    const item = await find(`/containers/${Id}/json`)
    if (!item) continue
    const name = item.Name.slice(1)
    const host = structuredClone(item.HostConfig)
    host.Mounts ??= []
    for (const mount of item.Mounts ?? []) {
      if (mount.Type === 'bind')
        problems.push(
          `${name} uses the folder ${mount.Source} of this server, which does not move along`,
        )
      if (mount.Type !== 'volume') continue
      const volume = await call('GET', `/volumes/${mount.Name}`)
      if (volume.Driver !== 'local' || Object.keys(volume.Options ?? {}).length)
        problems.push(`The storage ${mount.Name} is not on this server`)
      volumes.set(mount.Name, {
        name: mount.Name,
        labels: volume.Labels ?? {},
        size: sizes.get(mount.Name) ?? null,
      })
      // Storage without a name keeps the one Docker gave it.
      const bound =
        (host.Binds ?? []).some(
          (bind: string) => bind.split(':')[1] === mount.Destination,
        ) ||
        host.Mounts.some((other: any) => other.Target === mount.Destination)
      if (!bound)
        host.Mounts.push({
          Type: 'volume',
          Source: mount.Name,
          Target: mount.Destination,
          ReadOnly: !mount.RW,
        })
    }
    if (host.VolumesFrom?.length || /^container:/.test(host.NetworkMode ?? ''))
      problems.push(`${name} shares parts of another container`)
    if (host.Devices?.length || host.DeviceRequests?.length)
      problems.push(`${name} uses a device of this server`)
    const attached: Record<string, string[]> = {}
    for (const [network, raw] of Object.entries(
      item.NetworkSettings.Networks ?? {},
    )) {
      attached[network] = ((raw as any).Aliases ?? []).filter(
        (alias: string) => !Id.startsWith(alias),
      )
      if (['bridge', 'host', 'none'].includes(network)) continue
      const found = await call(
        'GET',
        `/networks/${encodeURIComponent(network)}`,
      )
      if (found.Driver !== 'bridge')
        problems.push(`The network ${network} only exists on this server`)
      networks.set(network, {
        name: network,
        labels: found.Labels ?? {},
        internal: !!found.Internal,
        guest: found.Labels?.['kloud.guest'] === 'true',
      })
    }
    const spec = { ...item.Config }
    if (Id.startsWith(spec.Hostname)) delete spec.Hostname
    delete spec.MacAddress
    delete spec.Image
    containers.push({
      id: Id,
      name,
      image: item.Image,
      reference: item.Config.Image,
      running: item.State.Running || item.State.Restarting,
      spec: { ...spec, HostConfig: host },
      networks: attached,
      ...(ship.database ? { files: await readSettings(tools, Id) } : {}),
    })
  }
  // Another app would go on writing to a copy that nobody uses any more.
  for (const other of all)
    if (!mine.includes(other))
      for (const mount of other.Mounts ?? [])
        if (mount.Type === 'volume' && volumes.has(mount.Name))
          problems.push(`The storage ${mount.Name} is also used by another app`)
  return {
    arch: (await call('GET', '/version')).Arch,
    containers,
    networks: [...networks.values()],
    volumes: [...volumes.values()],
    problems: [...new Set(problems)].slice(0, 50),
  }
}

/** Whether there is room for it here, and which images are missing. */
async function check(
  { call, find }: Tools,
  shipment: Shipment,
  replace: { containers: string[]; volumes: string[] },
) {
  const problems: string[] = []
  const arch = (await call('GET', '/version')).Arch
  if (arch !== shipment.arch)
    problems.push(
      `The servers have different processors (${shipment.arch} and ${arch}), so the same version cannot run on both`,
    )
  const ports = new Set<string>()
  for (const item of (await call('GET', '/containers/json')) as any[])
    for (const port of item.Ports ?? [])
      if (port.PublicPort && !replace.containers.includes(item.Id))
        ports.add(`${port.PublicPort}/${port.Type}`)
  for (const item of shipment.containers) {
    const other = await find(
      `/containers/${encodeURIComponent(item.name)}/json`,
    )
    if (other && !replace.containers.includes(other.Id))
      problems.push(`There is already a container ${item.name} on that server`)
    for (const [key, list] of Object.entries(
      item.spec.HostConfig?.PortBindings ?? {},
    ))
      for (const { HostPort } of (list as any[]) ?? [])
        if (HostPort && ports.has(`${HostPort}/${key.split('/')[1]}`))
          problems.push(`Port ${HostPort} is already in use on that server`)
  }
  for (const { name } of shipment.volumes)
    if ((await find(`/volumes/${name}`)) && !replace.volumes.includes(name))
      problems.push(
        `That server already has storage called ${name}, which may belong to an app that was deleted. If nobody needs it, remove it there with: docker volume rm ${name}`,
      )
  const missing: string[] = []
  for (const image of new Set(shipment.containers.map((item) => item.image)))
    if (!(await find(`/images/${image}/json`))) missing.push(image)
  return { problems: [...new Set(problems)], missing }
}

const tagOf = (image: string) => `kloud-moved:${image.slice(7, 19)}`

function start(
  config: ConnectorConfig,
  ship: Extract<Ship, { action: 'ship-send' | 'ship-receive' }>,
) {
  for (const [id, old] of transfers)
    if (old.ended && Date.now() - old.ended > hours) transfers.delete(id)
  if (transfers.has(ship.transfer)) return { ok: true }
  const transfer: Transfer = { state: 'running', bytes: 0 }
  transfers.set(ship.transfer, transfer)
  const signal = AbortSignal.timeout(hours)
  const work =
    ship.action === 'ship-send'
      ? send(config, ship, transfer, signal)
      : receive(config, ship, transfer, signal)
  work
    .then(() => {
      transfer.state = 'done'
    })
    .catch((error) => {
      transfer.state = 'failed'
      transfer.error = String(error.message).slice(0, 400)
    })
    .finally(() => {
      transfer.ended = Date.now()
    })
  return { ok: true }
}
async function request(
  config: ConnectorConfig,
  transfer: string,
  part: number,
  signal: AbortSignal,
  body?: Uint8Array,
  end?: string,
) {
  for (let failures = 0; ;) {
    signal.throwIfAborted()
    let response: Response
    try {
      response = await fetch(
        new URL(`connectors/ship/${transfer}/parts/${part}`, config.apiUrl),
        {
          method: body ? 'POST' : 'GET',
          headers: {
            authorization: `Bearer ${config.token}`,
            ...(body ? { 'content-type': 'application/octet-stream' } : {}),
            ...(end ? { 'x-kloud-end': end } : {}),
          },
          body: body as Uint8Array<ArrayBuffer> | undefined,
          signal: AbortSignal.any([signal, AbortSignal.timeout(180000)]),
        },
      )
      if (response.status >= 500) throw new Error(`${response.status}`)
      // The other server needs a moment.
      if (response.status === 202) {
        await response.body?.cancel()
        continue
      }
      if (!response.ok)
        throw Object.assign(new Error('The copy was stopped'), { final: true })
      const content = Buffer.from(await response.arrayBuffer())
      return { content, end: response.headers.get('x-kloud-end') }
    } catch (error) {
      if ((error as any).final || ++failures > 10) throw error
      await delay(2000, undefined, { signal })
    }
  }
}
/** The program in the image of this connector, with a volume and no network. */
async function helper(
  config: ConnectorConfig,
  volume: string,
  write: boolean,
  args: string[],
) {
  const { find } = dockerTools(
    config,
    config.deploymentsDir,
    AbortSignal.timeout(30000),
  )
  const self = await find(`/containers/${hostname()}/json`)
  const image = process.env.MESH_IMAGE || self?.Image
  if (!image) throw new Error('Moving storage needs the packaged connector')
  return [
    'run',
    '--rm',
    '--interactive',
    '--init',
    '--network',
    'none',
    '--user',
    '0:0',
    '--no-healthcheck',
    '--security-opt',
    'no-new-privileges',
    '--label',
    'kloud.internal=true',
    '--mount',
    // The program in an image must not fill a volume before the copy does.
    `type=volume,source=${volume},target=/data,volume-nocopy${write ? '' : ',readonly'}`,
    image,
    'node',
    'apps/connector/dist/ship-node.js',
    ...args,
  ]
}
function docker(config: ConnectorConfig, args: string[], signal: AbortSignal) {
  const child = spawn(
    'docker',
    ['--host', dockerHost(config.dockerSocket), ...args],
    {
      signal,
      killSignal: 'SIGKILL',
      windowsHide: true,
      env: commandEnvironment('docker'),
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  )
  let errors = ''
  child.stderr.on('data', (chunk) => (errors = (errors + chunk).slice(-2000)))
  child.stdin.on('error', () => {})
  const done = new Promise<void>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (code) =>
      code === 0
        ? resolve()
        : reject(new Error(errors.trim().slice(-400) || 'Docker failed')),
    )
  })
  done.catch(() => {})
  return { child, done }
}
async function send(
  config: ConnectorConfig,
  ship: { transfer: string; payload: ShipPayload; last: boolean },
  transfer: Transfer,
  signal: AbortSignal,
) {
  const { payload } = ship
  const stop = new AbortController()
  const both = AbortSignal.any([signal, stop.signal])
  let args: string[]
  let known: Buffer | undefined
  const tools = dockerTools(config, config.deploymentsDir, signal)
  if ('image' in payload) {
    await tools.run(['tag', payload.image, tagOf(payload.image)])
    args = ['save', tagOf(payload.image)]
  } else {
    known = copied.get(payload.volume)
    copied.delete(payload.volume)
    args = await helper(config, payload.volume, false, [
      'pack',
      ...(ship.last ? ['last'] : []),
    ])
  }
  const { child, done } = docker(config, args, both)
  child.stdin.end(known)
  const hash: Hash = createHash('sha256')
  let part = 0
  let waiting: Buffer[] = []
  let size = 0
  // The start of a volume says what is in it, which the next copy builds on.
  let head: Buffer | undefined = Buffer.alloc(0)
  const flush = async (end?: string) => {
    await request(
      config,
      ship.transfer,
      part++,
      both,
      Buffer.concat(waiting),
      end,
    )
    waiting = []
    size = 0
  }
  try {
    for await (const raw of child.stdout) {
      let chunk = raw as Buffer
      hash.update(chunk)
      transfer.bytes += chunk.length
      if ('volume' in payload && !ship.last && head) {
        head = Buffer.concat([head, chunk])
        if (head.length >= 4) {
          const length = head.readUInt32BE()
          if (head.length >= 4 + length) {
            copied.set(payload.volume, entriesOf(head.subarray(4, 4 + length)))
            head = undefined
          }
        }
      }
      while (size + chunk.length >= shipParts) {
        waiting.push(chunk.subarray(0, shipParts - size))
        chunk = chunk.subarray(shipParts - size)
        await flush()
      }
      if (chunk.length) {
        waiting.push(chunk)
        size += chunk.length
      }
    }
    await done
    await flush(hash.digest('hex'))
  } catch (error) {
    stop.abort()
    throw error
  } finally {
    if ('image' in payload)
      await tools.run(['rmi', tagOf(payload.image)]).catch(() => {})
  }
}
const entriesOf = (header: Buffer) =>
  gzipSync(JSON.stringify(JSON.parse(gunzipSync(header).toString()).entries))

async function receive(
  config: ConnectorConfig,
  ship: { transfer: string; payload: ShipPayload; last: boolean },
  transfer: Transfer,
  signal: AbortSignal,
) {
  const { payload } = ship
  const stop = new AbortController()
  const both = AbortSignal.any([signal, stop.signal])
  let args = ['load', '--quiet']
  if ('volume' in payload) {
    args = await helper(config, payload.volume, true, [
      'unpack',
      ...(received.has(payload.volume) ? [] : ['first']),
      ...(ship.last ? ['last'] : []),
    ])
    if (ship.last) received.delete(payload.volume)
    else received.add(payload.volume)
  }
  const { child, done } = docker(config, args, both)
  child.stdout.resume()
  const hash = createHash('sha256')
  try {
    for (let part = 0; ; part++) {
      const { content, end } = await request(config, ship.transfer, part, both)
      hash.update(content)
      transfer.bytes += content.length
      if (content.length && !child.stdin.write(content))
        await Promise.race([once(child.stdin, 'drain'), done])
      if (end === null) continue
      if (end !== hash.digest('hex'))
        throw new Error('The copy is not the same as the original')
      break
    }
    child.stdin.end()
    await done
  } catch (error) {
    // What the program said explains more than a closed pipe.
    stop.abort()
    throw error
  }
  if ('image' in payload) {
    const { find } = dockerTools(config, config.deploymentsDir, signal)
    if (!(await find(`/images/${tagOf(payload.image)}/json`)))
      throw new Error('The image did not arrive')
  }
}

async function create(
  config: ConnectorConfig,
  signal: AbortSignal,
  ship: Extract<Ship, { action: 'ship-create' }>,
) {
  const tools = dockerTools(config, config.deploymentsDir, signal)
  const { call, find, run } = tools
  const { shipment, guest } = ship
  if (guest)
    for (const item of shipment.containers) {
      const [problem] = unsafeFor(
        { HostConfig: item.spec.HostConfig, Mounts: [] },
        { limits: guest } as any,
      )
      if (problem) throw new Error(`${item.name} ${problem}`)
      if (
        item.spec.HostConfig.Binds?.some((bind: string) => /^[/.~]/.test(bind))
      )
        throw new Error(`${item.name} uses a folder of the server`)
    }
  for (const network of shipment.networks) {
    const { 'kloud.project': project, ...labels } = network.labels
    if (network.guest)
      await guestNetwork(
        config,
        signal,
        network.name,
        project ?? ship.network,
        labels,
        network.internal,
      )
    else if (guest)
      throw new Error(`The network ${network.name} is not for a space`)
    else if (!(await find(`/networks/${encodeURIComponent(network.name)}`)))
      await call('POST', '/networks/create', {
        Name: network.name,
        Driver: 'bridge',
        Internal: network.internal,
        Labels: network.labels,
      })
  }
  if (guest) await guard(config, signal)
  const made: string[] = []
  const volumes: string[] = []
  try {
    for (const { name, labels } of shipment.volumes) {
      if (await find(`/volumes/${name}`))
        throw new Error(`There is already storage called ${name}`)
      await call('POST', '/volumes/create', { Name: name, Labels: labels })
      volumes.push(name)
    }
    for (const item of shipment.containers) {
      // Its usual name, unless that means something else on this server.
      const usual =
        !/^sha256:|@/.test(item.reference) &&
        !/^[a-f0-9]{12,64}$/.test(item.reference)
          ? item.reference
          : undefined
      const arrived = (await find(`/images/${item.image}/json`))
        ? item.image
        : tagOf(item.image)
      const there =
        usual && (await find(`/images/${encodeURIComponent(usual)}/json`))
      if (usual && !there) await run(['tag', arrived, usual])
      const same =
        usual && (!there || there.Id === item.image || arrived !== item.image)
      const names = Object.keys(item.networks)
      const first = names.includes(item.spec.HostConfig.NetworkMode)
        ? item.spec.HostConfig.NetworkMode
        : names[0]
      const endpoint = (network: string) =>
        ['bridge', 'host', 'none'].includes(network)
          ? {}
          : { Aliases: item.networks[network] }
      const { Id } = await call(
        'POST',
        `/containers/create?name=${encodeURIComponent(item.name)}`,
        {
          ...item.spec,
          Image: same ? usual : arrived,
          HostConfig: {
            ...item.spec.HostConfig,
            ...(guest
              ? {
                  CapDrop: guestHost(guest, '').CapDrop,
                  SecurityOpt: guestHost(guest, '').SecurityOpt,
                }
              : {}),
            NetworkMode: first ?? item.spec.HostConfig.NetworkMode,
          },
          ...(first
            ? {
                NetworkingConfig: {
                  EndpointsConfig: { [first]: endpoint(first) },
                },
              }
            : {}),
        },
      )
      made.push(Id)
      if (item.files) await writeSettings(tools, Id, item.files)
      for (const network of names)
        if (network !== first)
          await call(
            'POST',
            `/networks/${encodeURIComponent(network)}/connect`,
            { Container: Id, EndpointConfig: endpoint(network) },
          )
    }
  } catch (error) {
    await remove(tools, { containers: made, volumes }).catch(() => {})
    throw error
  }
  // The name from the way here is not needed next to the usual one. Docker
  // refuses when it is the only one, which then stays.
  for (const image of new Set(shipment.containers.map((item) => item.image)))
    await run(['rmi', tagOf(image)]).catch(() => {})
  return { containers: made }
}

/** Waits for nothing. Whoever asks does so again until it is ready. */
async function health({ find }: Tools, containers: string[]) {
  let ready = true
  for (const id of containers) {
    const item = await find(`/containers/${id}/json`)
    const name = item?.Name.slice(1)
    if (!item) return { ready: false, problem: 'A container is gone' }
    const { State: state } = item
    // A task that ended well, such as one that prepares a database.
    if (state.Status === 'exited' && state.ExitCode === 0) continue
    if (item.RestartCount > 0 || state.Status === 'exited')
      return { ready: false, problem: `${name} does not stay running there` }
    if (state.Health?.Status === 'unhealthy')
      return { ready: false, problem: `${name} fails its health check there` }
    if (
      !state.Running ||
      state.Health?.Status === 'starting' ||
      // Without a check of its own, staying up for a while has to do.
      (!state.Health && Date.now() - Date.parse(state.StartedAt) < 5000)
    )
      ready = false
  }
  return { ready }
}
async function remove(
  { run, call, find }: Tools,
  what: { containers: string[]; volumes: string[] },
) {
  for (const id of what.containers)
    if (await find(`/containers/${id}/json`)) await run(['rm', '--force', id])
  for (const name of what.volumes) {
    copied.delete(name)
    received.delete(name)
    // Docker refuses when something else uses it.
    if (await find(`/volumes/${name}`)) await call('DELETE', `/volumes/${name}`)
  }
  return { ok: true }
}
