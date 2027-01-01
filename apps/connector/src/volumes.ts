/** Deletes storage that nothing uses, and knows what belongs to Kloud itself. */
import type { ConnectorConfig } from './config.js'
import { engine } from './deployment-process.js'

/** What compose.dashboard.yaml and compose.connector.yaml call theirs. */
const names = new Set([
  'postgres-data',
  'kloud-backups',
  'secrets',
  'update-requests',
  'update-state',
  'connector-pm2-unused',
  'connector-pm2-logs-unused',
])
const label = (volume: any, name: string) =>
  volume.Labels?.[`com.docker.compose.${name}`] as string | undefined

export const usesVolume = (containers: any[], name: string) =>
  containers.some((item) =>
    (item.Mounts ?? []).some(
      (mount: any) => mount.Type === 'volume' && mount.Name === name,
    ),
  )
/** Volumes of Kloud, also while it is stopped or its containers are gone. */
export function ownVolumes(volumes: any[], containers: any[]) {
  const own = new Set<string>()
  const internal = containers.filter(
    (item) => item.Labels?.['kloud.internal'] === 'true',
  )
  const projects = new Map<string, number>()
  for (const volume of volumes) {
    const project = label(volume, 'project')
    if (project && names.has(label(volume, 'volume') ?? ''))
      projects.set(project, (projects.get(project) ?? 0) + 1)
  }
  for (const volume of volumes) {
    const project = label(volume, 'project')
    if (
      volume.Labels?.['kloud.internal'] === 'true' ||
      usesVolume(internal, volume.Name) ||
      // Two of these names together are no coincidence.
      (project &&
        names.has(label(volume, 'volume') ?? '') &&
        projects.get(project)! > 1)
    )
      own.add(volume.Name)
  }
  return own
}

/**
 * Looks again right before it deletes, because the list in the dashboard can be
 * an hour old. Docker refuses as well when a container has it. Never forced.
 */
export async function removeVolume(config: ConnectorConfig, name: unknown) {
  if (
    typeof name !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,255}$/.test(name)
  )
    throw new Error('Invalid volume')
  const call = (method: string, path: string) =>
    engine(config.dockerSocket, method, path)
  const [{ Volumes: volumes }, containers] = await Promise.all([
    call('GET', '/volumes'),
    call('GET', '/containers/json?all=true'),
  ])
  if (!(volumes ?? []).some((item: any) => item.Name === name))
    return { gone: true }
  if (ownVolumes(volumes, containers).has(name))
    return { problem: 'It belongs to Kloud itself' }
  if (usesVolume(containers, name)) return { problem: 'A container uses it' }
  try {
    await call('DELETE', `/volumes/${encodeURIComponent(name)}`)
  } catch (error) {
    if (/\b409\b/.test(error instanceof Error ? error.message : ''))
      return { problem: 'A container uses it' }
    return { problem: 'Docker could not delete it' }
  }
  return { deleted: true }
}
