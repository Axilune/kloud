/** What a friend's space may use. Projects outside any space have no limits. */
import { spaceMayUse, wildcardAbove } from './wildcards.js'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import type { PlatformConfig } from '@kloud/protocol/platform'
import type { Guest, SpaceLimits } from '@kloud/protocol/spaces'
import type { User } from './auth.js'
import { hasServer } from './permissions.js'
import { publicOrigin } from './security.js'

type Database = Pick<PoolClient, 'query'>
export interface Space {
  id: string
  name: string
  limits: SpaceLimits
}
// Used when an app or a database does not say how much it needs.
export const defaultMemory = 512
/** Explains a limit in words that are safe to show in a deployment log. */
export class SpaceLimitError extends HTTPException {}
const refuse = (message: string, status: 403 | 409 = 403) =>
  new SpaceLimitError(status, { message })
const within = (name: string, root: string) =>
  name === root || name.endsWith(`.${root}`)

export async function spaceOf(
  db: Database,
  project: string,
): Promise<Space | null> {
  const space = (
    await db.query<Space>(
      'SELECT s.id,s.name,s.limits FROM spaces s JOIN projects p ON p.space=s.id WHERE p.slug=$1',
      [project],
    )
  ).rows[0]
  return space ? (await applied(db, [space]))[0]! : null
}
/** Fills in what a trusted space may use. */
export async function applied<T extends Pick<Space, 'limits'>>(
  db: Database,
  spaces: T[],
): Promise<T[]> {
  if (!spaces.some((space) => space.limits.trusted)) return spaces
  const servers = (
    await db.query<{ id: string }>(
      'SELECT id FROM connectors WHERE NOT revoked',
    )
  ).rows.map((row) => row.id)
  return spaces.map((space) =>
    space.limits.trusted
      ? {
          ...space,
          limits: {
            ...space.limits,
            servers: space.limits.all_servers
              ? servers
              : servers.filter((id) => space.limits.servers.includes(id)),
            domains: [],
            own_domains: true,
            ports: { from: 1024, to: 65535 },
          },
        }
      : space,
  )
}
/** Servers a project may use, or null when it may use all of them. */
export async function allowedServers(db: Database, project: string) {
  return (await spaceOf(db, project))?.limits.servers ?? null
}
/** Some features manage a server or its data, so a space cannot use them. */
export async function demandOutsideSpace(
  db: Database,
  user: User,
  project: string,
) {
  if (!hasServer(user, 'projects.manage') && (await spaceOf(db, project)))
    throw refuse('Ask the person who runs this Kloud to change this')
}
export async function demandServerAllowed(
  db: Database,
  project: string,
  connector: string,
) {
  const space = await spaceOf(db, project)
  if (!space) return null
  if (!space.limits.servers.includes(connector))
    throw refuse('Your space cannot use this server')
  return space
}
/** Containers of a space only start where the connector can restrict them. */
export async function demandRestrictions(db: Database, connector: string) {
  const host = await db.query(
    "SELECT 1 FROM connectors WHERE id=$1 AND 'restricted-v1'=ANY(capabilities)",
    [connector],
  )
  if (!host.rowCount)
    throw refuse(
      'Update the connector on this server before a shared space uses it',
      409,
    )
}
export function demandPortAllowed(space: Space | null, port: number) {
  if (!space) return
  const { ports } = space.limits
  if (!ports) throw refuse('Your space cannot open ports')
  if (port < ports.from || port > ports.to)
    throw refuse(`Your space can open ports ${ports.from} to ${ports.to}`)
}
export async function demandHostnameAllowed(
  db: Database,
  project: string,
  hostname: string,
) {
  const space = await spaceOf(db, project)
  if (!space) return
  const { domains, own_domains, trusted } = space.limits
  // Another path of a name also decides what its visitors see.
  const taken = await db.query(
    `SELECT 1 FROM service_domains d JOIN projects p ON p.slug=d.project
     WHERE d.config->>'hostname'=$1 AND p.space IS DISTINCT FROM $2`,
    [hostname, space.id],
  )
  if (taken.rowCount) throw refuse('This domain is already used', 409)
  const above = await wildcardAbove(db, hostname)
  if (above) {
    if (
      !above.covers ||
      hostname === new URL(publicOrigin).hostname ||
      !(await spaceMayUse(db, above.id, space.id))
    )
      throw refuse(`Your space cannot use names below ${above.name}`)
    return
  }
  if (trusted) {
    const reserved = (
      await db.query<{ name: string }>(
        "SELECT jsonb_array_elements_text(limits->'domains') AS name FROM spaces WHERE id<>$1",
        [space.id],
      )
    ).rows
    if (
      hostname === new URL(publicOrigin).hostname ||
      reserved.some((row) => within(hostname, row.name))
    )
      throw refuse('This domain is already used', 409)
    return
  }
  if (domains.some((root) => within(hostname, root))) return
  const allowed = domains.length
    ? `Use a name under ${domains.join(' or ')}`
    : 'Your space cannot use this domain'
  if (!own_domains) throw refuse(allowed)
  // Their own domain, so nothing that the rest of this Kloud already uses.
  const used = (
    await db.query<{ name: string }>(
      `SELECT name FROM dns_zones
       UNION SELECT d.config->>'hostname' FROM service_domains d JOIN projects p ON p.slug=d.project WHERE p.space IS DISTINCT FROM $1
       UNION SELECT entry->>'hostname' FROM tunnels WHERE entry->>'hostname' IS NOT NULL
       UNION SELECT jsonb_array_elements_text(limits->'domains') FROM spaces`,
      [space.id],
    )
  ).rows.map((row) => row.name)
  const site = (name: string) => name.split('.').slice(-2).join('.')
  if (
    [...used, new URL(publicOrigin).hostname].some(
      (name) => site(name) === site(hostname),
    )
  )
    throw refuse(allowed)
}

/** Checks what is known before the connector sees the containers themselves. */
export async function demandConfigAllowed(
  db: Database,
  project: string,
  config: PlatformConfig,
) {
  const space = await demandServerAllowed(db, project, config.connector_id)
  if (!space) return
  await demandRestrictions(db, config.connector_id)
  for (const port of config.runtime.ports) demandPortAllowed(space, port.host)
  if (config.runtime.networks.some((name) => name !== `kloud-db-${project}`))
    throw refuse('Your space cannot join other Docker networks')
}

/**
 * Counts an app or database against its space, and returns the limits that its
 * containers get. The caller holds a lock on the space through `spaces`.
 */
export async function reserve(
  db: Database,
  project: string,
  name: string,
  wanted: { memory_mb?: number; cpus?: number } = {},
): Promise<Guest | null> {
  const space = await spaceOf(db, project)
  if (!space) return null
  await db.query('SELECT 1 FROM spaces WHERE id=$1 FOR UPDATE', [space.id])
  const memory_mb = wanted.memory_mb ?? defaultMemory
  const cpus = wanted.cpus ?? Math.min(1, space.limits.cpus)
  const { trusted } = space.limits
  const used = (
    await db.query(
      `SELECT COALESCE(sum(u.memory_mb),0)::int AS memory_mb,COALESCE(sum(u.cpus),0)::float8 AS cpus
       FROM space_usage u JOIN projects p ON p.slug=u.project WHERE p.space=$1 AND NOT (u.project=$2 AND u.name=$3)`,
      [space.id, project, name],
    )
  ).rows[0]
  if (!trusted && used.memory_mb + memory_mb > space.limits.memory_mb)
    throw refuse(
      `This needs ${memory_mb} MB of memory, and your space has ${Math.max(0, space.limits.memory_mb - used.memory_mb)} MB left`,
      409,
    )
  // Small rounding differences must not refuse the last share of a CPU.
  if (!trusted && used.cpus + cpus > space.limits.cpus + 0.001)
    throw refuse(
      `This needs ${cpus} CPU, and your space has ${Math.max(0, +(space.limits.cpus - used.cpus).toFixed(2))} left`,
      409,
    )
  await db.query(
    'INSERT INTO space_usage(project,name,memory_mb,cpus) VALUES($1,$2,$3,$4) ON CONFLICT(project,name) DO UPDATE SET memory_mb=$3,cpus=$4',
    [project, name, memory_mb, cpus],
  )
  return {
    memory_mb: trusted ? (wanted.memory_mb ?? null) : memory_mb,
    cpus: trusted ? (wanted.cpus ?? null) : cpus,
    ports: space.limits.ports,
  }
}
