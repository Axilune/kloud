import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { requireUser, type Env } from './auth.js'
import { permissionTransaction } from './permissions.js'
import { demandDatabase } from './database-permissions.js'
import { demandService } from './service-permissions.js'

/** One word or two that group the services of a project, like "Database". */
export async function migrateTags(db: Pick<PoolClient, 'query'>) {
  if (
    (await db.query('SELECT version FROM migrations WHERE version=46')).rowCount
  )
    return
  await db.query(`
    ALTER TABLE services ADD COLUMN tag text;
    ALTER TABLE database_resources ADD COLUMN tag text;
    INSERT INTO migrations(version) VALUES(46);
  `)
}

const tagBody = z
  .object({
    tag: z
      .string()
      .trim()
      .max(40)
      .transform((value) => value || null)
      .nullable(),
  })
  .strict()
export const tags = new Hono<Env>()
tags.use('/projects/*', requireUser)
tags.put('/projects/:project/services/:service/tag', async (c) => {
  const { tag } = tagBody.parse(await c.req.json())
  const { project, service } = c.req.param()
  await permissionTransaction(c.get('user'), async (db, actor) => {
    await demandService(actor, project, 'update', service, db)
    const updated = await db.query(
      'UPDATE services SET tag=$3 WHERE project_slug=$1 AND slug=$2',
      [project, service, tag],
    )
    if (!updated.rowCount)
      throw new HTTPException(404, { message: 'App not found' })
  })
  return c.json({ ok: true })
})
tags.put('/projects/:project/databases/:id/tag', async (c) => {
  const { tag } = tagBody.parse(await c.req.json())
  const project = c.req.param('project')
  const id = z.string().uuid().parse(c.req.param('id'))
  await permissionTransaction(c.get('user'), async (db, actor) => {
    await demandDatabase(actor, project, 'manage', id, db)
    await db.query(
      'UPDATE database_resources SET tag=$3 WHERE project=$1 AND id=$2',
      [project, id, tag],
    )
  })
  return c.json({ ok: true })
})
