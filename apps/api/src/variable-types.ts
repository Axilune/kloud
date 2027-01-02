import { isDeepStrictEqual } from 'node:util'
import {
  buildVariables,
  platformConfigSchema,
  type PlatformConfig,
} from '@kloud/protocol/platform'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import { unseal } from './platform-secrets.js'
import { sharedNow, sharedOfRun, withShared } from './shared-variables.js'

const argument = (type?: string) => type === 'build' || type === 'both'

/**
 * Build values used to be separate settings. They are shown as variables, and
 * only a name that has another value while the app runs stays where it was.
 */
export function liftBuildValues(config: PlatformConfig): PlatformConfig {
  if (config.source.type !== 'github') return config
  const values = config.runtime.environment
  const types = { ...config.variable_types }
  const lift = (
    from: Record<string, string>,
    alone: 'build' | 'secret',
    shared: 'both' | 'secret-both',
  ) => {
    const left: Record<string, string> = {}
    for (const [key, value] of Object.entries(from))
      if (!Object.hasOwn(values, key)) {
        values[key] = value
        types[key] = alone
      } else if (values[key] === value && !Object.hasOwn(types, key))
        types[key] = shared
      else left[key] = value
    return left
  }
  const source = config.source.config
  if (source.build_arguments) {
    const left = lift(source.build_arguments, 'build', 'both')
    if (Object.keys(left).length) source.build_arguments = left
    else delete source.build_arguments
  }
  if (config.build_inputs)
    config.build_inputs.secrets = lift(
      config.build_inputs.secrets,
      'secret',
      'secret-both',
    )
  config.variable_types = types
  return pruneTypes(config)
}

/** Forgets the types of variables that are gone. */
export function pruneTypes(config: PlatformConfig): PlatformConfig {
  const types = Object.entries(config.variable_types ?? {}).filter(([key]) =>
    Object.hasOwn(config.runtime.environment, key),
  )
  if (types.length) config.variable_types = Object.fromEntries(types)
  else delete config.variable_types
  return config
}

/** The variables of the running app, without those for the build alone. */
export function runningVariables(config: PlatformConfig) {
  return Object.fromEntries(
    Object.entries(config.runtime.environment).filter(([key]) => {
      const type = Object.hasOwn(config.variable_types ?? {}, key)
        ? config.variable_types![key]
        : undefined
      return type !== 'build' && type !== 'secret'
    }),
  )
}

/** The names that only reach the build if the Dockerfile asks for them. */
export function automaticArguments(config: PlatformConfig) {
  if (config.source.type !== 'github') return undefined
  return Object.keys(config.runtime.environment).filter(
    (key) => !Object.hasOwn(config.variable_types ?? {}, key),
  )
}

/** Puts every variable where a server looks for it, which knows no types. */
export function applyVariableTypes(config: PlatformConfig): PlatformConfig {
  const types = Object.entries(config.variable_types ?? {})
  const values = config.runtime.environment
  if (config.source.type === 'github')
    for (const [key, type] of types) {
      if (!Object.hasOwn(values, key)) continue
      if (argument(type)) {
        const source = config.source.config
        source.build_arguments = {
          ...source.build_arguments,
          [key]: values[key]!,
        }
      } else if (type !== 'runtime') {
        config.build_inputs ??= { secrets: {}, registries: [] }
        config.build_inputs.secrets[key] = values[key]!
      }
    }
  config.runtime.environment = runningVariables(config)
  delete config.variable_types
  return config
}

/** An older connector refuses build values for the services of a Compose file. */
export function demandVariableTypes(
  config: PlatformConfig,
  capabilities: string[],
) {
  if (
    config.source.type === 'github' &&
    config.source.config.kind === 'compose' &&
    Object.values(config.variable_types ?? {}).some(argument) &&
    !capabilities.includes('build-variables-v1')
  )
    throw new HTTPException(409, {
      message:
        'Update the connector on this server first. This one cannot use variables while building a Compose app.',
    })
}

/** Everything about an app except its variables. */
function besidesVariables(config: PlatformConfig) {
  const { variable_types: _types, build_inputs, runtime, ...rest } = config
  const { environment: _environment, ...others } = runtime
  return {
    ...rest,
    runtime: others,
    registries: build_inputs?.registries ?? [],
    connections: build_inputs?.registry_connection_ids ?? [],
  }
}
/** Names in the lines of a Compose file that choose an image. */
const imageVariables = (content: string) =>
  content
    .split('\n')
    .filter((line) => /\bimage["']?\s*:/.test(line))
    .flatMap((line) =>
      [
        ...line.replaceAll('$$', '').matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)/g),
      ].map((match) => match[1]!),
    )

export interface VariableRestart {
  /** Whether the saved variables can be used without a new build. */
  possible: boolean
  /** Variables that what runs now was built with. */
  used: string[]
  fixed: string[] | null
}
/**
 * Compares the saved settings with those of the running version. Undefined if
 * more than variables changed, because only a deployment applies the rest.
 */
export function variableRestart(
  running: PlatformConfig,
  saved: PlatformConfig,
  asked: string[] | null,
): VariableRestart | undefined {
  const parsed = [running, saved].map((config) =>
    platformConfigSchema.safeParse(config),
  )
  if (!parsed[0]!.success || !parsed[1]!.success) return
  const before = liftBuildValues(parsed[0]!.data)
  const after = liftBuildValues(parsed[1]!.data)
  if (!isDeepStrictEqual(besidesVariables(before), besidesVariables(after)))
    return
  const { source } = after
  const fixed =
    source.type === 'compose'
      ? imageVariables(source.content)
      : source.type === 'github' && source.config.kind !== 'static'
        ? asked
        : []
  const used = (config: PlatformConfig) => [
    ...buildVariables(config, fixed),
    // Values that differ from those of the running app stay apart.
    ...(config.source.type === 'github'
      ? [
          ...Object.keys(config.source.config.build_arguments ?? {}),
          ...Object.keys(config.build_inputs?.secrets ?? {}),
        ]
      : []),
  ]
  return {
    possible: !used(before).length && !used(after).length,
    used: [...new Set(used(before))],
    fixed,
  }
}

/** The running version of an app, and whether its variables can change alone. */
export async function restartOf(
  db: Pick<PoolClient, 'query'>,
  project: string,
  service: string,
) {
  const saved = (
    await db.query(
      'SELECT id,connector_id,encrypted_config FROM service_revisions WHERE project=$1 AND service=$2 ORDER BY revision_number DESC LIMIT 1',
      [project, service],
    )
  ).rows[0]
  const live = (
    await db.query(
      `SELECT r.commit,r.artifacts,r.connector_id,r.encrypted_shared,v.encrypted_config FROM service_runs r JOIN service_revisions v ON v.id=r.revision
       WHERE v.project=$1 AND v.service=$2 AND r.status='succeeded' ORDER BY r.receipt_order DESC LIMIT 1`,
      [project, service],
    )
  ).rows[0]
  // Its images are only on the server that it was deployed to.
  if (!saved || !live?.artifacts || live.connector_id !== saved.connector_id)
    return
  // A rollback or restart builds nothing, so the one that did knows.
  const built = (
    await db.query(
      `SELECT r.build_arguments FROM service_runs r JOIN service_revisions v ON v.id=r.revision
       WHERE v.project=$1 AND v.service=$2 AND r.artifacts=$3 AND r.build_arguments IS NOT NULL ORDER BY r.receipt_order DESC LIMIT 1`,
      [project, service, live.artifacts],
    )
  ).rows[0]
  // What the project shares reaches the app too, so it counts as much.
  const shared = await sharedNow(db, project, service)
  const restart = variableRestart(
    withShared(
      unseal(live.encrypted_config),
      sharedOfRun(live.encrypted_shared),
    ),
    withShared(unseal(saved.encrypted_config), shared),
    built?.build_arguments ?? null,
  )
  return (
    restart && {
      restart,
      revision: saved.id as string,
      commit: live.commit as string | null,
      artifacts: live.artifacts as Record<string, string>,
      shared,
    }
  )
}

/** What the Dockerfile of a deployment asked for, to show it to people. */
export async function migrateBuildArguments(db: PoolClient) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=68')).rowCount)
    return
  await db.query('ALTER TABLE service_runs ADD COLUMN build_arguments text[]')
  await db.query('INSERT INTO migrations(version) VALUES(68)')
}
