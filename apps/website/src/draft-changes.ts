import { environmentChanges } from '@kloud/protocol/environment'
import type { PlatformConfig } from '@kloud/protocol/platform'

export interface DraftChange {
  kind: 'added' | 'changed' | 'removed'
  /** The name of a variable, or a setting in words. */
  name: string
  variable: boolean
  /** From what to what, for a setting where that is short. */
  detail?: string
}

/** The same text for the same settings, whatever the order of their keys. */
const text = (value: unknown) =>
  JSON.stringify(value, (_, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : item,
  )
const same = (a: unknown, b: unknown) => text(a) === text(b)
const limit = (unit: string) => (value: unknown) =>
  value === undefined ? 'no limit' : `${value}${unit}`

/** What a person changed in the settings of an app since they were saved. */
export function draftChanges(
  saved: PlatformConfig | undefined,
  config: PlatformConfig | undefined,
  /** The saved variables, in plain text once those were shown. */
  original: Record<string, string>,
): DraftChange[] {
  if (!saved || !config) return []
  const changes: DraftChange[] = []
  const { added, changed, removed } = environmentChanges(
    original,
    config.runtime.environment,
  )
  const types = (key: string) =>
    (saved.variable_types?.[key] ?? '') !== (config.variable_types?.[key] ?? '')
  const retyped = Object.keys(config.runtime.environment).filter(
    (key) => types(key) && !added.includes(key) && !changed.includes(key),
  )
  for (const [kind, names] of [
    ['added', added],
    ['changed', [...changed, ...retyped].sort()],
    ['removed', removed],
  ] as const)
    for (const name of names) changes.push({ kind, name, variable: true })

  const setting = (
    name: string,
    before: unknown,
    after: unknown,
    say?: (value: unknown) => string,
  ) => {
    if (!same(before, after))
      changes.push({
        kind: 'changed',
        name,
        variable: false,
        detail: say && `from ${say(before)} to ${say(after)}`,
      })
  }
  const was = saved.runtime,
    now = config.runtime
  setting('Where the app comes from', saved.source, config.source)
  setting('Private registries', saved.build_inputs, config.build_inputs)
  setting('Server', saved.connector_id, config.connector_id)
  setting('How it is deployed', saved.deployment, config.deployment)
  setting('Memory limit', was.memoryMb, now.memoryMb, limit(' MB'))
  setting('Processor limit', was.cpus, now.cpus, limit(''))
  setting('When it starts again', was.restart, now.restart)
  setting('Ports of the server', was.ports, now.ports)
  setting('Folders that stay', was.volumes, now.volumes)
  setting('Networks', was.networks, now.networks)
  setting('Health check', was.healthcheck, now.healthcheck)
  return changes
}

/** One line about all of them, such as "1 added, 2 changed". */
export function describeChanges(changes: DraftChange[]) {
  if (changes.every((change) => change.variable))
    return (['added', 'changed', 'removed'] as const)
      .map((kind) => [
        changes.filter((change) => change.kind === kind).length,
        kind,
      ])
      .filter(([count]) => count)
      .map((part) => part.join(' '))
      .join(', ')
  const names = changes
    .slice(0, 3)
    .map((change) =>
      change.detail ? `${change.name} ${change.detail}` : change.name,
    )
  const more = changes.length - names.length
  return `${names.join(', ')}${more ? ` and ${more} more` : ''}`
}
