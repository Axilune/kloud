/** What the whole server uses, read from files the kernel keeps anyway. */
import { readFile, statfs } from 'node:fs/promises'
import { dockerGet } from './docker.js'
import type { MeasuredVolume, ServerMetrics } from '@kloud/protocol'
import { ownVolumes, swarmVolumes, usesVolume } from './volumes.js'

/** Busy and total time of all processor cores since the server started. */
export function readCpu(stat: string) {
  const fields = stat.split('\n')[0]!.trim().split(/\s+/).slice(1).map(Number)
  // Guests are part of user time already, so only the first eight count.
  const total = fields.slice(0, 8).reduce((sum, value) => sum + value, 0)
  const idle = (fields[3] ?? 0) + (fields[4] ?? 0)
  return {
    total,
    busy: total - idle,
    cores: stat.match(/^cpu\d+ /gm)?.length || 1,
  }
}
export function readMemory(info: string) {
  const value = (name: string) =>
    Number(new RegExp(`^${name}:\\s+(\\d+) kB`, 'm').exec(info)?.[1]) * 1024
  const total = value('MemTotal')
  return { memory: total - value('MemAvailable'), memory_total: total }
}
export function serverMetrics(folder: string) {
  let before: ReturnType<typeof readCpu> | undefined
  return async (): Promise<ServerMetrics | undefined> => {
    try {
      const [stat, info, disk] = await Promise.all([
        readFile('/proc/stat', 'utf8'),
        readFile('/proc/meminfo', 'utf8'),
        // A folder of the host, so this is the disk that apps use as well.
        statfs(folder),
      ])
      const now = readCpu(stat)
      const last = before
      before = now
      return {
        cpu:
          last && now.total > last.total
            ? Math.max(
                0,
                ((now.busy - last.busy) / (now.total - last.total)) * 100,
              )
            : null,
        cores: now.cores,
        ...readMemory(info),
        disk: (disk.blocks - disk.bfree) * disk.bsize,
        disk_total: disk.blocks * disk.bsize,
      }
    } catch {
      // Not Linux, or a locked down container. The rest still works.
      return undefined
    }
  }
}

/**
 * Sizes of volumes. Docker has to walk through all files for this, so it is
 * asked once an hour, and less often when it takes long.
 */
export function volumeSizes(socket: string, get = dockerGet) {
  let sizes = new Map<string, MeasuredVolume>()
  let next = Date.now() + 2 * 60 * 1000
  let running = false
  const read = async () => {
    running = true
    const started = Date.now()
    try {
      const answer = await get(
        socket,
        '/system/df?type=volume',
        AbortSignal.timeout(10 * 60 * 1000),
        10 * 60 * 1000,
      )
      const containers = await get(
        socket,
        '/containers/json?all=true',
        AbortSignal.timeout(10000),
      )
      const swarm = await swarmVolumes((path) =>
        get(socket, path, AbortSignal.timeout(10000)),
      )
      const kloud = ownVolumes(answer.Volumes ?? [], containers)
      sizes = new Map(
        (answer.Volumes ?? []).flatMap((volume: any) =>
          volume.UsageData?.Size >= 0
            ? [
                [
                  volume.Name,
                  {
                    name: volume.Name,
                    size: volume.UsageData.Size,
                    used:
                      volume.UsageData.RefCount !== 0 ||
                      usesVolume(containers, volume.Name) ||
                      !swarm ||
                      swarm.has(volume.Name),
                    ...(kloud.has(volume.Name) ? { kloud: true } : {}),
                  },
                ] as const,
              ]
            : [],
        ),
      )
    } catch {
      // Tried again next time.
    } finally {
      running = false
      // At most one percent of the time goes to measuring.
      next =
        Date.now() +
        Math.min(
          24 * 60 * 60 * 1000,
          Math.max(60 * 60 * 1000, (Date.now() - started) * 100),
        )
    }
  }
  return () => {
    if (!running && Date.now() > next) void read()
    return sizes
  }
}
