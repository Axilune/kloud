import { request } from 'node:http'
import {
  slug,
  snapshotSchema,
  type Snapshot,
  type Container,
} from '@kloud/protocol'

interface CPUStats {
  cpu_usage?: { total_usage?: number; percpu_usage?: number[] }
  system_cpu_usage?: number
  online_cpus?: number
}
interface Sample extends CPUStats {
  traffic?: { rx: number; tx: number; at: number }
}
/** Bytes in and out over all networks, or nothing for the host's network. */
function trafficOf(stats: any) {
  const networks = Object.values(stats.networks ?? {}) as any[]
  if (!networks.length) return undefined
  const sum = (field: string) =>
    networks.reduce((total, item) => total + (Number(item[field]) || 0), 0)
  return { rx: sum('rx_bytes'), tx: sum('tx_bytes'), at: Date.now() }
}

export function dockerGet(
  socketPath: string,
  path: string,
  signal?: AbortSignal,
  timeout = 4000,
): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = request(
      { socketPath, path, signal, method: 'GET', timeout },
      (response) => {
        const chunks: Buffer[] = []
        let size = 0
        response.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > 8 * 1024 * 1024)
            req.destroy(new Error('Docker response too large'))
          else chunks.push(chunk)
        })
        response.on('end', () => {
          if (response.statusCode !== 200) {
            reject(new Error(`Docker returned ${response.statusCode}`))
            return
          }
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString()))
          } catch (error) {
            reject(error)
          }
        })
        response.on('error', reject)
      },
    )
    req.on('timeout', () => req.destroy(new Error('Docker request timed out')))
    req.on('error', reject)
    req.end()
  })
}
export function metrics(
  stats: any,
  previous?: CPUStats,
): Pick<Container, 'cpu' | 'memory' | 'memoryLimit'> {
  const prior = previous ?? stats.precpu_stats
  const cpuDelta =
    stats.cpu_stats?.cpu_usage?.total_usage - prior?.cpu_usage?.total_usage
  const systemDelta =
    stats.cpu_stats?.system_cpu_usage - prior?.system_cpu_usage
  const cpus =
    stats.cpu_stats?.online_cpus ??
    stats.cpu_stats?.cpu_usage?.percpu_usage?.length ??
    1
  const cpu =
    prior?.system_cpu_usage > 0 && systemDelta > 0 && cpuDelta >= 0
      ? (cpuDelta / systemDelta) * cpus * 100
      : null
  const usage = stats.memory_stats?.usage,
    limit = stats.memory_stats?.limit
  const cache =
    stats.memory_stats?.stats?.inactive_file ??
    stats.memory_stats?.stats?.total_inactive_file ??
    0
  return {
    cpu: cpu !== null && Number.isFinite(cpu) ? cpu : null,
    memory: Number.isFinite(usage) ? Math.max(0, usage - cache) : null,
    memoryLimit: Number.isFinite(limit) && limit > 0 ? limit : null,
  }
}
/** Docker lists a published port once for each address family. */
export function containerPorts(list: any): NonNullable<Container['ports']> {
  const ports = new Map<string, NonNullable<Container['ports']>[number]>()
  for (const item of Array.isArray(list) ? list : []) {
    if (item.Type !== 'tcp' && item.Type !== 'udp') continue
    const key = `${item.Type}:${item.PrivatePort}`
    if (ports.get(key)?.published) continue
    ports.set(key, {
      port: item.PrivatePort,
      protocol: item.Type,
      ...(item.PublicPort ? { published: item.PublicPort } : {}),
    })
  }
  return [...ports.values()].sort((a, b) => a.port - b.port).slice(0, 100)
}
// Sockets, clocks and the like, which are not storage.
const system = /^\/(?:etc|dev|proc|sys|run|var\/run|lib\/modules)(?:\/|$)/
export async function collect(
  socket: string,
  host: string,
  get = dockerGet,
  previous = new Map<string, Sample>(),
  volumes: () => Map<string, { size: number }> = () => new Map(),
  /** Folders that Kloud made for an app are not worth a mention. */
  ownFolder?: string,
): Promise<Snapshot> {
  const signal = AbortSignal.timeout(10000)
  const list = await get(socket, '/containers/json?all=true', signal)
  if (!Array.isArray(list) || list.length > 5000)
    throw new Error('Invalid Docker inventory')
  // Docker reports all memory of the server for a container without a limit.
  const total = await get(socket, '/info', signal)
    .then((info) => Number(info?.MemTotal) || Infinity)
    .catch(() => Infinity)
  const output: Container[] = []
  const samples = new Map<string, Sample>()
  const sizes = volumes()
  const eligible = list.filter(
    (item) => item.Labels?.['kloud.internal'] !== 'true',
  )
  let cursor = 0
  await Promise.all(
    Array.from({ length: Math.min(8, eligible.length) }, async () => {
      while (cursor < eligible.length) {
        signal.throwIfAborted()
        const item = eligible[cursor++]
        let usage: Pick<
          Container,
          'cpu' | 'memory' | 'memoryLimit' | 'rx' | 'tx'
        > = {
          cpu: null,
          memory: null,
          memoryLimit: null,
        }
        if (item.State === 'running') {
          try {
            const stats = await get(
              socket,
              `/containers/${item.Id}/stats?stream=false&one-shot=true`,
              signal,
            )
            usage = metrics(stats, previous.get(item.Id))
            if (usage.memoryLimit && usage.memoryLimit >= total)
              usage.memoryLimit = null
            const traffic = trafficOf(stats)
            const before = previous.get(item.Id)?.traffic
            if (traffic && before && traffic.at > before.at) {
              const seconds = (traffic.at - before.at) / 1000
              // Counters start again with the container.
              usage.rx = Math.max(0, traffic.rx - before.rx) / seconds
              usage.tx = Math.max(0, traffic.tx - before.tx) / seconds
            }
            if (stats.cpu_stats)
              samples.set(item.Id, { ...stats.cpu_stats, traffic })
          } catch {
            /* Container may disappear during collection. */
          }
        }
        const project = slug.safeParse(item.Labels?.['kloud.project']),
          application = slug.safeParse(item.Labels?.['kloud.application'])
        const disk = (item.Mounts ?? []).flatMap((mount: any) =>
          mount.Type === 'volume' && sizes.has(mount.Name)
            ? [sizes.get(mount.Name)!.size]
            : [],
        )
        const folders = [
          ...new Set<string>(
            (item.Mounts ?? []).flatMap((mount: any) =>
              mount.Type === 'bind' &&
              typeof mount.Source === 'string' &&
              mount.Source.length <= 1024 &&
              !system.test(mount.Source) &&
              !(ownFolder && mount.Source.startsWith(`${ownFolder}/`))
                ? [mount.Source]
                : [],
            ),
          ),
        ].slice(0, 50)
        output.push({
          id: item.Id,
          name: item.Names?.[0]?.replace(/^\//, '') ?? item.Id.slice(0, 12),
          ...(typeof item.Image === 'string' && item.Image
            ? { image: item.Image }
            : {}),
          state: item.State,
          ...(/\((healthy|unhealthy|health: starting)\)/.test(item.Status ?? '')
            ? {
                health: item.Status.includes('(unhealthy)')
                  ? ('unhealthy' as const)
                  : item.Status.includes('(healthy)')
                    ? ('healthy' as const)
                    : ('starting' as const),
              }
            : {}),
          project: project.success ? project.data : null,
          application: application.success ? application.data : null,
          ...usage,
          ports: containerPorts(item.Ports),
          ...(disk.length
            ? {
                disk: disk.reduce((sum: number, size: number) => sum + size, 0),
              }
            : {}),
          ...((item.Mounts ?? []).some((mount: any) => mount.Type === 'volume')
            ? {
                volumes: item.Mounts.filter(
                  (mount: any) => mount.Type === 'volume' && mount.Name,
                )
                  .map((mount: any) => mount.Name)
                  .slice(0, 100),
              }
            : {}),
          ...(folders.length ? { folders } : {}),
        })
      }
    }),
  )
  signal.throwIfAborted()
  const snapshot = snapshotSchema.parse({
    version: 1,
    type: 'snapshot',
    host,
    containers: output,
  })
  previous.clear()
  for (const [id, sample] of samples) previous.set(id, sample)
  return snapshot
}

/** One-shot responses omit precpu_stats; retain samples per host between polls. */
export function createCollector(
  socket: string,
  host: string,
  get = dockerGet,
  volumes?: () => Map<string, { size: number }>,
  ownFolder?: string,
) {
  const previous = new Map<string, Sample>()
  return () => collect(socket, host, get, previous, volumes, ownFolder)
}
