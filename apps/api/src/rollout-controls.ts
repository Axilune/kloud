import type { PoolClient } from 'pg'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { requireUser, type Env } from './auth.js'
import { pool } from './db.js'
import { permissionTransaction } from './permissions.js'
import { demandService } from './service-permissions.js'
import { cancelledLog } from './deploy-steps.js'

export async function migrateCancelling(db: Pick<PoolClient, 'query'>) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=70')).rowCount)
    return
  await db.query(`
    -- Kept only if the deployment really stopped because of it.
    ALTER TABLE service_runs ADD COLUMN cancel_requested timestamptz;
    -- From then on it changes the running app, so it can no longer be cancelled.
    ALTER TABLE service_runs ADD COLUMN applying timestamptz;
    UPDATE service_runs SET cancel_requested=COALESCE(finished,now()) WHERE status='failed' AND log='${cancelledLog}';
    INSERT INTO migrations(version) VALUES(70);
  `)
}
export const rolloutControls = new Hono<Env>()
rolloutControls.use('*', requireUser)
const base = '/projects/:project/services/:service'
rolloutControls.get(`${base}/queue`, async (c) => {
  await demandService(
    c.get('user'),
    c.req.param('project'),
    'read',
    c.req.param('service'),
  )
  const args = [c.req.param('project'), c.req.param('service')]
  return c.json({
    release:
      (
        await pool.query(
          'SELECT serving,paused,reason,updated FROM service_release_state WHERE project=$1 AND service=$2',
          args,
        )
      ).rows[0] ?? null,
    runs: (
      await pool.query(
        `SELECT r.id,r.revision,r.commit,r.receipt_order,r.status,r.created,x.stage,x.candidate,x.previous FROM service_runs r JOIN service_revisions v ON v.id=r.revision LEFT JOIN service_rollouts x ON x.run=r.id WHERE v.project=$1 AND v.service=$2 ORDER BY r.receipt_order DESC LIMIT 50`,
        args,
      )
    ).rows,
  })
})
rolloutControls.post(`${base}/runs/:id/cancel`, async (c) => {
  const id = z.string().uuid().parse(c.req.param('id'))
  const cancelled = await permissionTransaction(
    c.get('user'),
    async (db, actor) => {
      await demandService(
        actor,
        c.req.param('project'),
        'deploy',
        c.req.param('service'),
        db,
      )
      // The server takes the same lock before it changes the running app.
      const run = (
        await db.query(
          `SELECT r.status,r.applying,COALESCE('cancel-v1'=ANY(c.capabilities),false) AS able
         FROM service_runs r JOIN service_revisions v ON v.id=r.revision JOIN connectors c ON c.id=r.connector_id
         WHERE r.id=$1 AND v.project=$2 AND v.service=$3 FOR UPDATE OF r`,
          [id, c.req.param('project'), c.req.param('service')],
        )
      ).rows[0]
      if (!run)
        throw new HTTPException(404, { message: 'Deployment not found' })
      if (run.status === 'queued') {
        await db.query(
          "UPDATE service_runs SET status='failed',cancel_requested=now(),finished=now(),log=$2 WHERE id=$1",
          [id, cancelledLog],
        )
        return true
      }
      if (run.status !== 'running')
        throw new HTTPException(409, {
          message: 'This deployment has already ended',
        })
      if (run.applying)
        throw new HTTPException(409, {
          message:
            'The new version is already taking over, so it is too late to cancel. Roll back once it is done.',
        })
      if (!run.able)
        throw new HTTPException(409, {
          message:
            'Update the connector on this server to cancel a deployment that has started',
        })
      await db.query(
        'UPDATE service_runs SET cancel_requested=COALESCE(cancel_requested,now()) WHERE id=$1',
        [id],
      )
      return false
    },
  )
  // A deployment that has started ends once its server has cleaned up.
  return c.json({ cancelled, cancelling: !cancelled })
})
