import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import type { User } from './auth.js'
import { demandServer, hasServer } from './permissions.js'
import { demandService } from './service-permissions.js'
import { spaceOf } from './space-limits.js'
import { memberSpaces } from './spaces.js'

/** Whether someone may save a connection of their own. */
export const canConnectGit = async (
  db: Pick<PoolClient, 'query'>,
  actor: User,
) => hasServer(actor, 'git.create') || !!(await memberSpaces(db, actor)).length

export async function demandGitCreation(
  db: Pick<PoolClient, 'query'>,
  actor: User,
  project: string | null,
  service?: string,
) {
  if (project === null) {
    if (service || !(await canConnectGit(db, actor)))
      throw new HTTPException(403, {
        message: 'You may not connect Git accounts. Ask whoever runs Kloud.',
      })
    return
  }
  // People in a space bring their own account, for their own apps.
  if (!(service && (await spaceOf(db, project))))
    demandServer(actor, 'git.create')
  if (service) await demandService(actor, project, 'deploy', service, db)
  else {
    demandServer(actor, 'git.manage')
    if (
      !(await db.query('SELECT 1 FROM projects WHERE slug=$1', [project]))
        .rowCount
    )
      throw new HTTPException(404, { message: 'Project not found' })
  }
}
export function demandGitSharing(
  actor: User,
  scope: string,
  projectAccess: boolean,
) {
  if (scope === 'shared' || projectAccess) demandServer(actor, 'git.manage')
  if (projectAccess && scope !== 'shared')
    throw new HTTPException(400, {
      message: 'Only shared connections can be available to project deployers.',
    })
}
