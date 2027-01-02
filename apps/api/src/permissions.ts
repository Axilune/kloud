import { nameOf } from './account-names.js'
import { accountsEnabled } from './global-accounts.js'
import { z } from 'zod'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import { pool, transaction } from './db.js'
import type { User } from './auth.js'
import { serversManagedBy } from './server-admins.js'

export const serverCapabilities = [
  'dns.manage',
  'users.manage',
  'projects.create',
  'projects.manage',
  'connectors.manage',
  'connectors.operate',
  'inventory.manage',
  'volumes.delete',
  'git.create',
  'git.manage',
] as const
export type ServerCapability = (typeof serverCapabilities)[number]
export const containerCapabilities = [
  'view',
  'logs',
  'lifecycle',
  'terminal',
  'configuration',
] as const
export const capabilitySchema = z
  .array(z.enum(serverCapabilities))
  .max(serverCapabilities.length)
  .transform((v) => [...new Set(v)])
export const grantSchema = z
  .object({
    capability: z.enum(containerCapabilities),
    kind: z.enum(['all', 'id', 'name']),
    connector_id: z.string().uuid().nullable().default(null),
    target: z.string().min(1).max(256).nullable().default(null),
  })
  .strict()
  .superRefine((g, ctx) => {
    if (
      g.kind === 'all'
        ? g.connector_id !== null || g.target !== null
        : !g.connector_id || !g.target
    )
      ctx.addIssue({ code: 'custom', message: 'Invalid grant target' })
    if (g.kind === 'id' && !/^[a-f0-9]{64}$/.test(g.target ?? ''))
      ctx.addIssue({ code: 'custom', message: 'Invalid container ID' })
  })
export type Grant = z.infer<typeof grantSchema>
export function normalizeGrants(grants: Grant[]): Grant[] {
  const result = new Map<string, Grant>()
  for (const grant of grants) {
    result.set(JSON.stringify(grant), grant)
    if (grant.capability !== 'view') {
      const view = { ...grant, capability: 'view' as const }
      result.set(JSON.stringify(view), view)
    }
  }
  return [...result.values()]
}
export const hasServer = (u: User, capability: ServerCapability) =>
  u.admin || u.capabilities.includes(capability)
export function demandServer(u: User, capability: ServerCapability) {
  if (!hasServer(u, capability))
    throw new HTTPException(403, {
      message: 'Organization permission required',
    })
}
/** Rights that somebody can also have for only some servers. */
export type ConnectorCapability = Extract<
  ServerCapability,
  | 'connectors.manage'
  | 'connectors.operate'
  | 'inventory.manage'
  | 'volumes.delete'
>
export const hasConnector = (
  u: User,
  capability: ConnectorCapability,
  connector: string,
) => hasServer(u, capability) || !!u.servers?.includes(connector)
export function demandConnector(
  u: User,
  capability: ConnectorCapability,
  connector: string,
) {
  if (!hasConnector(u, capability, connector)) demandServer(u, capability)
}
export async function projectAccess(
  user: User,
  project: string,
  db: Pick<PoolClient, 'query'> = pool,
) {
  const row = (
    await db.query(
      `SELECT p.*,m.role FROM projects p LEFT JOIN memberships m
    ON m.project_slug=p.slug AND m.user_id=$2 WHERE p.slug=$1`,
      [project, user.id],
    )
  ).rows[0]
  if (!row || (!hasServer(user, 'projects.manage') && !row.role))
    throw new HTTPException(404, { message: 'Project not found' })
  return {
    ...row,
    can_manage_access:
      hasServer(user, 'projects.manage') || row.role === 'admin',
  }
}
export async function demandProjectAdmin(
  user: User,
  project: string,
  db: Pick<PoolClient, 'query'> = pool,
) {
  const access = await projectAccess(user, project, db)
  if (!access.can_manage_access)
    throw new HTTPException(403, {
      message: 'Project Administrator permission required',
    })
  return access
}
/** Whether `user` may rename and delete the project `p`, for queries. */
export const ownsProject = (everything: string, user: string) =>
  `(${everything}::boolean OR EXISTS(SELECT 1 FROM space_members o WHERE o.space=p.space AND o.user_id=${user}))`
/** For those who manage every project, or the space that this one is in. */
export async function demandProjectOwner(
  user: User,
  project: string,
  db: Pick<PoolClient, 'query'> = pool,
) {
  const everything = hasServer(user, 'projects.manage')
  const row = (
    await db.query(
      `SELECT p.slug,p.name,p.space,p.standalone,${ownsProject('$2', '$3')} AS owned FROM projects p WHERE p.slug=$1`,
      [project, everything, user.id],
    )
  ).rows[0]
  if (!row && everything)
    throw new HTTPException(404, { message: 'Project not found' })
  // The same answer for a project that this person may not know of.
  if (!row?.owned)
    throw new HTTPException(403, {
      message: 'Only people who manage this project or its space can do this',
    })
  return row as { slug: string; name: string; space: string | null }
}
// The outer query must use the effective inventory alias, never raw Docker labels.
export const visibleContainer = `($2::boolean OR EXISTS (
  SELECT 1 FROM memberships m WHERE m.user_id=$3 AND m.project_slug=inventory.project AND m.role='admin'
  ) OR EXISTS (SELECT 1 FROM container_grants g
    WHERE g.user_id=$3 AND g.project_slug=inventory.project AND g.capability='view' AND
    (g.kind='all' OR (g.connector_id=inventory.connector_id AND
      ((g.kind='id' AND g.target=inventory.container_id) OR (g.kind='name' AND g.target=inventory.data->>'name')))))
    OR EXISTS (SELECT 1 FROM service_grants sg JOIN services s ON s.project_slug=sg.project_slug AND s.slug=inventory.application
      WHERE sg.user_id=$3 AND sg.project_slug=inventory.project AND sg.capability='read' AND (sg.service IS NULL OR sg.service=s.slug)))`

// All permission/account mutations share this lock. Re-read the actor after locking,
// so a request waiting behind a revocation cannot use stale authority.
export async function permissionTransaction<T>(
  actor: User,
  fn: (db: PoolClient, current: User) => Promise<T>,
) {
  return transaction(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(842193)')
    const current = (
      await db.query<User>(
        `SELECT id,username,${nameOf('$1::uuid')} AS name,admin,capabilities FROM users WHERE id=$1 AND NOT disabled ${accountsEnabled() ? 'AND NOT invitation_pending' : ''}`,
        [actor.id],
      )
    ).rows[0]
    if (!current)
      throw new HTTPException(401, { message: 'Authentication required' })
    return fn(db, {
      ...current,
      servers: await serversManagedBy(db, current),
    })
  })
}
export async function protectAdministrators(
  db: PoolClient,
  before: { server: number; projects: string[] },
) {
  if (
    before.server &&
    !(
      await db.query('SELECT 1 FROM users WHERE admin AND NOT disabled LIMIT 1')
    ).rowCount
  )
    throw new HTTPException(409, {
      message: 'Cannot remove the last active Organization Administrator',
    })
  for (const project of before.projects) {
    if (
      !(
        await db.query(
          `SELECT 1 FROM memberships m JOIN users u ON u.id=m.user_id
      WHERE m.project_slug=$1 AND m.role='admin' AND NOT u.disabled LIMIT 1`,
          [project],
        )
      ).rowCount
    )
      throw new HTTPException(409, {
        message: 'Cannot remove the last active Project Administrator',
      })
  }
}
export async function administratorState(db: PoolClient) {
  return {
    server:
      (
        await db.query(
          'SELECT 1 FROM users WHERE admin AND NOT disabled LIMIT 1',
        )
      ).rowCount ?? 0,
    projects: (
      await db.query(
        `SELECT DISTINCT m.project_slug FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.role='admin' AND NOT u.disabled`,
      )
    ).rows.map((r) => r.project_slug as string),
  }
}
