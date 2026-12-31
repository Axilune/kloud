import { HTTPException } from 'hono/http-exception'
import { pool } from './db.js'
import type { User } from './auth.js'
import { projectAccess } from './permissions.js'

export const capabilities = [
  'read',
  'manage',
  'backup',
  'restore',
  'destinations',
  'reveal',
] as const
export type Capability = (typeof capabilities)[number]
type DB = Pick<import('pg').PoolClient, 'query'>
export async function demandDatabase(
  user: User,
  project: string,
  capability: Capability,
  resource: string | null,
  db: DB = pool,
) {
  const access = await projectAccess(user, project, db)
  if (
    !access.can_manage_access &&
    !(
      await db.query(
        'SELECT 1 FROM database_grants WHERE user_id=$1 AND project=$2 AND capability=$3 AND (resource IS NULL OR resource=$4)',
        [user.id, project, capability, resource],
      )
    ).rowCount
  )
    throw new HTTPException(403, {
      message: `Database ${capability} permission required`,
    })
  if (
    resource &&
    !(
      await db.query(
        'SELECT 1 FROM database_resources WHERE id=$1 AND project=$2',
        [resource, project],
      )
    ).rowCount
  )
    throw new HTTPException(404)
}
