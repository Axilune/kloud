/** Buckets and keys of S3 storage, through the tool in its own image. */
import { spawn } from 'node:child_process'
import {
  bucketName,
  isPublicPolicy,
  keyPolicy,
  publicPolicy,
  readKeyPolicy,
  s3Ports,
  type S3Overview,
} from '@kloud/protocol/buckets'
import type { ConnectorConfig } from './config.js'
import { commandEnvironment, dockerHost, engine } from './deployment-process.js'

/** Something the person can do something about. */
class Refused extends Error {}
const known: Record<string, string> = {
  BucketAlreadyOwnedByYou: 'There already is a bucket with this name',
}
const limit = 16 * 1024 * 1024
const deleting = new Set<string>()

/** The tool opens its input more than once, which only works with a file. */
const withInput =
  'f=$(mktemp) && cat >"$f" && mcli --json "$@" <"$f"; c=$?; rm -f "$f"; exit $c'

/** Runs the tool inside the container. The login never is an argument. */
function tool(
  config: ConnectorConfig,
  container: string,
  login: string,
  args: string[],
  input = '',
  timeout = 30000,
) {
  return new Promise<any[]>((resolve, reject) => {
    const child = spawn(
      'docker',
      [
        '--host',
        dockerHost(config.dockerSocket),
        'exec',
        '--interactive',
        '--env',
        'MC_HOST_kloud',
        container,
        'sh',
        '-c',
        withInput,
        'sh',
        ...args,
      ],
      {
        windowsHide: true,
        signal: AbortSignal.timeout(timeout),
        env: { ...commandEnvironment('docker'), MC_HOST_kloud: login },
        stdio: ['pipe', 'pipe', 'ignore'],
      },
    )
    const output: Buffer[] = []
    let size = 0
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) child.kill('SIGKILL')
      else output.push(chunk)
    })
    child.on('error', reject)
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.on('close', (code) => {
      const lines: any[] = []
      for (const line of Buffer.concat(output).toString().split('\n'))
        try {
          if (line.trim()) lines.push(JSON.parse(line))
        } catch {
          // Not every line is an answer.
        }
      const failed = lines.find((line) => line.status === 'error')
      if (failed)
        reject(
          new Refused(
            known[failed.error?.cause?.error?.Code] ??
              String(
                failed.error?.cause?.message ||
                  failed.error?.message ||
                  'The storage refused this',
              ).slice(0, 300),
          ),
        )
      else if (code) reject(new Refused('The storage did not answer'))
      else resolve(lines)
    })
  })
}

async function open(config: ConnectorConfig, id: unknown) {
  if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id))
    throw new Error('Invalid container')
  const container = await engine(
    config.dockerSocket,
    'GET',
    `/containers/${id}/json`,
  )
  if (container.Config.Labels?.['kloud.internal'] === 'true')
    throw new Error('Internal containers cannot be operated')
  if (!container.State.Running)
    throw new Refused('Start the app first, it is stopped')
  const env = new Map<string, string>(
    (container.Config.Env ?? []).map((item: string) => {
      const at = item.indexOf('=')
      return [item.slice(0, at), item.slice(at + 1)]
    }),
  )
  const user = env.get('MINIO_ROOT_USER'),
    password = env.get('MINIO_ROOT_PASSWORD')
  if (!user || !password)
    throw new Refused(
      'It needs the variables MINIO_ROOT_USER and MINIO_ROOT_PASSWORD',
    )
  const login = `http://${encodeURIComponent(user)}:${encodeURIComponent(password)}@127.0.0.1:${s3Ports.files}`
  return (args: string[], input?: string, timeout?: number) =>
    tool(config, id, login, args, input, timeout)
}
type Call = Awaited<ReturnType<typeof open>>

async function overview(call: Call, container: string): Promise<S3Overview> {
  const [names, accounts, info] = await Promise.all([
    call(['ls', 'kloud']),
    call(['admin', 'accesskey', 'ls', 'kloud/']),
    call(['admin', 'info', 'kloud']),
  ])
  const buckets = names
    .filter((item) => item.type === 'folder')
    .map((item) => String(item.key).replace(/\/$/, ''))
    .slice(0, 500)
  const ids = accounts
    .flatMap((item) => item.svcaccs ?? [])
    .map((item) => String(item.accessKey))
    .slice(0, 500)
  const [details, keys] = await Promise.all([
    buckets.length
      ? call(['stat', ...buckets.map((name) => `kloud/${name}`)])
      : [],
    ids.length ? call(['admin', 'accesskey', 'info', 'kloud/', ...ids]) : [],
  ])
  const server = info[0]?.info?.servers?.[0]
  const drive = server?.drives?.[0]
  return {
    version: server?.version ?? null,
    buckets: details.map((item) => {
      const name = String(item.name).replace(/\/$/, '')
      const { type, policy } = item.Policy ?? {}
      return {
        name,
        bytes: Number(item.Usage?.size ?? 0),
        files: Number(item.Usage?.objectsCount ?? 0),
        access:
          !type || type === 'none'
            ? 'private'
            : isPublicPolicy(parsed(policy), name)
              ? 'public'
              : 'custom',
        deleting: deleting.has(`${container}/${name}`),
      }
    }),
    keys: keys.map((item) => {
      const access = item.impliedPolicy ? null : readKeyPolicy(item.policy)
      return {
        id: String(item.accessKey),
        name: String(item.name ?? ''),
        access,
        custom: !item.impliedPolicy && !access,
      }
    }),
    disk: drive
      ? { free: Number(drive.availspace), total: Number(drive.totalspace) }
      : null,
  }
}
function parsed(policy: unknown) {
  try {
    return typeof policy === 'string' ? JSON.parse(policy) : policy
  } catch {
    return null
  }
}
const bucketOf = (name: unknown) => {
  if (typeof name !== 'string' || !bucketName.test(name))
    throw new Refused('This is not a valid bucket name')
  return name
}

async function change(call: Call, container: string, raw: any) {
  if (raw.op === 'overview') return overview(call, container)
  if (raw.op === 'create-key') {
    const buckets = raw.buckets === null ? null : raw.buckets?.map(bucketOf)
    if (
      (buckets !== null && !buckets?.length) ||
      typeof raw.write !== 'boolean' ||
      typeof raw.name !== 'string'
    )
      throw new Error('Invalid key')
    const [made] = await call(
      [
        'admin',
        'accesskey',
        'create',
        'kloud/',
        '--policy',
        '/dev/stdin',
        '--name',
        raw.name,
      ],
      JSON.stringify(keyPolicy(buckets, raw.write)),
    )
    return { id: made.accessKey, secret: made.secretKey }
  }
  if (raw.op === 'delete-key') {
    if (typeof raw.key !== 'string' || !/^[A-Za-z0-9_.]{3,128}$/.test(raw.key))
      throw new Error('Invalid key')
    await call(['admin', 'accesskey', 'rm', 'kloud/', raw.key])
    return { ok: true }
  }
  const bucket = bucketOf(raw.bucket)
  const target = `kloud/${bucket}`
  if (raw.op === 'create-bucket') {
    await call(['mb', target])
    return { ok: true }
  }
  if (raw.op === 'access') {
    if (raw.public)
      await call(
        ['anonymous', 'set-json', '/dev/stdin', target],
        JSON.stringify(publicPolicy(bucket)),
      )
    else await call(['anonymous', 'set', 'private', target])
    return { ok: true }
  }
  if (raw.op === 'delete-bucket') {
    if (!raw.files) {
      await call(['rb', target])
      return { ok: true }
    }
    // Millions of files take longer than an answer may take.
    const key = `${container}/${bucket}`
    if (deleting.has(key)) return { deleting: true }
    deleting.add(key)
    const work = call(['rb', '--force', target], '', 6 * 60 * 60 * 1000)
      .then(() => ({ ok: true }))
      .finally(() => deleting.delete(key))
    work.catch(() => {})
    return Promise.race([
      work,
      new Promise((resolve) =>
        setTimeout(resolve, 20000, { deleting: true }).unref(),
      ),
    ])
  }
  throw new Error('Unknown operation')
}
/** Passes on why the storage refused, which other failures never do. */
export async function s3Operation(config: ConnectorConfig, raw: any) {
  try {
    return await change(await open(config, raw.container), raw.container, raw)
  } catch (error) {
    if (error instanceof Refused) return { problem: error.message }
    throw error
  }
}
