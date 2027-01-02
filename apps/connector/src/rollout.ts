import { setTimeout as delay } from 'node:timers/promises'
import type { DeploymentPolicy } from '@kloud/protocol/platform'

export type RolloutStage =
  | 'prepared'
  | 'dependency-restart'
  | 'dependencies'
  | 'started'
  | 'ready'
  | 'cutover'
  | 'serving'
  | 'retired'
  | 'failed'
  | 'uncertain'
export interface ComposeReleaseDetails {
  targets: Record<
    string,
    {
      candidate: string
      previous: string | null
      original: string
      action: 'redeploy' | 'restart'
      stopGraceSeconds?: number
    }
  >
  commits: Record<string, string>
  hashes: Record<string, string>
  images: Record<string, string>
  dependencies: string[]
  directory?: string
  project?: string
}
export interface RolloutContext {
  /** Settles that the running app changes now. Throws if somebody cancelled. */
  apply?: () => Promise<void>
  /** Does not stop when somebody cancels, for what must not stop halfway. */
  steady?: AbortSignal
  compose?: ComposeReleaseDetails
  job?: any
  policy: DeploymentPolicy
  serving?: string | null
  progress: (
    stage: RolloutStage,
    candidate: string,
    previous: string | null,
  ) => Promise<{ applied?: boolean }>
  httpProbe: (
    candidate: string,
    probe: NonNullable<DeploymentPolicy['readiness']['http']>,
    signal: AbortSignal,
  ) => Promise<boolean>
}
export interface RolloutDriver {
  inspect: (name: string) => Promise<any>
  create: (name: string, spec: any) => Promise<string>
  start: (id: string) => Promise<void>
  stop: (id: string, seconds: number) => Promise<void>
  remove: (id: string) => Promise<void>
  /** Lets other apps find it under the name of the app. */
  takeName?: (id: string) => Promise<boolean>
}
/** Somebody stopped it before it changed the running app. */
export class CancelledDeployment extends Error {
  constructor() {
    super('This deployment was cancelled')
  }
}
/** Whether it ended because of that, and not because something else broke. */
export const endedByCancel = (error: unknown, cancel: AbortSignal) =>
  error instanceof CancelledDeployment ||
  (cancel.aborted && error instanceof Error && error.name === 'AbortError')
export class UncertainRolloutError extends Error {
  readonly uncertain = true
}
export function assertOverlap(spec: any, reviewed: boolean) {
  if (!reviewed)
    throw new Error(
      'Review blue/green compatibility before replacing this existing application',
    )
  const host = spec.HostConfig ?? {}
  if (
    Object.keys(host.PortBindings ?? {}).length ||
    spec.HostConfig?.PublishAllPorts
  )
    throw new Error(
      'This app opens a port of the server itself, so two versions cannot run at once. Change that, or turn off deploying without downtime for this app.',
    )
  if (
    ['host', 'none'].includes(host.NetworkMode) ||
    host.NetworkMode?.startsWith('container:')
  )
    throw new Error('Blue/green requires isolated container networking')
  if (
    (host.Mounts ?? []).some((v: any) => !v.ReadOnly) ||
    (host.Binds ?? []).some((v: string) => !v.endsWith(':ro')) ||
    Object.keys(spec.Volumes ?? {}).length
  )
    throw new Error(
      'This app writes to storage, and two versions at once could damage its files. Change that, or turn off deploying without downtime for this app.',
    )
  if (
    Object.values(spec.NetworkingConfig?.EndpointsConfig ?? {}).some(
      (v: any) => v.IPAMConfig?.IPv4Address || v.IPAMConfig?.IPv6Address,
    )
  )
    throw new Error('Blue/green cannot overlap fixed container addresses')
}
export function candidateSpec(spec: any, candidate: string) {
  const next = structuredClone(spec)
  // Linux allows 64 characters. The end holds the unique release id.
  next.Hostname = candidate.slice(-63).replace(/^[^a-zA-Z0-9]+/, '')
  next.Labels = { ...next.Labels, 'kloud.release': candidate }
  for (const endpoint of Object.values(
    next.NetworkingConfig?.EndpointsConfig ?? {},
  ) as any[]) {
    endpoint.Aliases = [candidate]
    delete endpoint.IPAMConfig
  }
  return next
}
/** Whether it ran long enough without stopping. */
export function waited(
  state: { StartedAt?: string },
  readiness: DeploymentPolicy['readiness'],
  now = Date.now(),
) {
  return (
    !readiness.waitSeconds ||
    now - Date.parse(state.StartedAt ?? '') >= readiness.waitSeconds * 1000
  )
}
/** NGINX sends nothing new to the old version, which finishes what it has. */
export async function drain(
  policy: DeploymentPolicy,
  signal: AbortSignal,
  log: (text: string) => void,
) {
  const seconds = policy.drainSeconds ?? 5
  if (!seconds) return
  log(
    `Visitors use the new version. The old one stops in ${seconds} seconds.\n`,
  )
  await delay(seconds * 1000, undefined, { signal })
}
export const stopQuery = (policy: DeploymentPolicy, seconds: number) =>
  `t=${seconds}${policy.stopSignal ? `&signal=${policy.stopSignal}` : ''}`
export async function waitReadiness(
  driver: RolloutDriver,
  candidate: string,
  context: RolloutContext,
  signal: AbortSignal,
  log: (text: string) => void,
  heartbeat?: () => Promise<unknown>,
) {
  const readiness = context.policy.readiness
  if (!readiness.dockerHealth && !readiness.http && !readiness.waitSeconds)
    throw new Error('Choose how Kloud can tell that the new version is ready')
  const deadline = Date.now() + readiness.timeoutSeconds * 1000
  while (Date.now() <= deadline) {
    signal.throwIfAborted()
    if (heartbeat) await heartbeat()
    const state = (await driver.inspect(candidate)).State
    if (!state.Running)
      throw new Error(
        'The new version stopped before it was ready, so the old one keeps running',
      )
    const dockerReady =
      !readiness.dockerHealth || state.Health?.Status === 'healthy'
    const httpReady =
      !readiness.http ||
      (await context.httpProbe(
        candidate,
        readiness.http,
        AbortSignal.any([
          signal,
          AbortSignal.timeout(
            Math.min(
              readiness.http.timeoutSeconds * 1000,
              Math.max(1, deadline - Date.now()),
            ),
          ),
        ]),
      ))
    if (
      dockerReady &&
      httpReady &&
      waited(state, readiness) &&
      Date.now() <= deadline
    )
      return
    log(
      `Readiness pending: Docker=${dockerReady ? 'ready' : 'not ready'}, HTTP=${httpReady ? 'ready' : 'not ready'}.\n`,
    )
    await delay(
      Math.min(
        readiness.intervalSeconds * 1000,
        Math.max(1, deadline - Date.now()),
      ),
      undefined,
      { signal },
    )
  }
  throw new Error(
    'The new version was not ready in time, so the old one keeps running',
  )
}
export async function runBlueGreen(
  driver: RolloutDriver,
  spec: any,
  candidate: string,
  original: any | null,
  context: RolloutContext,
  signal: AbortSignal,
  log: (text: string) => void,
) {
  const previous = original?.Name?.replace(/^\//, '') ?? null
  if (original) assertOverlap(spec, context.policy.compatibilityReviewed)
  else if (Object.keys(spec.HostConfig?.PortBindings ?? {}).length)
    throw new Error(
      'Blue/green requires managed routing instead of published host ports',
    )
  if (
    context.policy.readiness.dockerHealth &&
    (!spec.Healthcheck || spec.Healthcheck.Test?.[0] === 'NONE')
  )
    throw new Error(
      'The image has no health check of its own. Choose another way to tell that the new version is ready.',
    )
  await context.progress('prepared', candidate, previous)
  let created: string | undefined,
    switching = false
  try {
    created = await driver.create(candidate, candidateSpec(spec, candidate))
    await driver.start(created)
    await context.progress('started', candidate, previous)
    await waitReadiness(driver, created, context, signal, log, () =>
      context.progress('started', candidate, previous),
    )
    // Only now, so that nobody calls it too early. It has to be ready again
    // after that, because its networks were connected anew.
    if (await driver.takeName?.(created))
      await waitReadiness(driver, created, context, signal, log, () =>
        context.progress('started', candidate, previous),
      )
    await context.apply?.()
    await context.progress('ready', candidate, previous)
    switching = true
    const switchDeadline =
      Date.now() + context.policy.readiness.timeoutSeconds * 1000
    while (true) {
      signal.throwIfAborted()
      if ((await context.progress('cutover', candidate, previous)).applied)
        break
      if (Date.now() > switchDeadline)
        throw new Error('Managed proxy cutover was not confirmed')
      await delay(1000, undefined, { signal })
    }
    await context.progress('serving', candidate, previous)
    if (original) {
      await drain(context.policy, signal, log)
      await driver.stop(original.Id, context.policy.stopGraceSeconds)
      await driver.remove(original.Id)
    }
    await context.progress('retired', candidate, previous)
  } catch (error) {
    if (switching) {
      await context.progress('uncertain', candidate, previous).catch(() => {})
      throw new UncertainRolloutError(
        'Cutover outcome requires reconciliation; both releases were preserved',
      )
    }
    if (created) await driver.remove(created).catch(() => {})
    await context.progress('failed', candidate, previous).catch(() => {})
    throw error
  }
}
