/**
 * The last lines of containers that stopped. Docker deletes a log together
 * with its container, so each server sends the end of it here.
 */
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { databaseEngines } from '@kloud/protocol/databases'
import { requireUser, type Env } from './auth.js'
import { demandDatabase } from './database-permissions.js'
import { pool, transaction } from './db.js'
import { projectAccess } from './permissions.js'
import { seal, unseal } from './platform-secrets.js'
import { digest } from './security.js'

type Database = Pick<PoolClient, 'query'>
export async function migrateContainerEnds(db: Database) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=53')).rowCount)
    return
  await db.query(`
    CREATE TABLE container_ends (
      id uuid PRIMARY KEY,
      connector_id uuid NOT NULL REFERENCES connectors ON DELETE CASCADE,
      container_id text NOT NULL, name text NOT NULL, image text,
      -- An app, a container that was assigned to a project, or a database.
      project text REFERENCES projects ON DELETE CASCADE,
      service text, application text,
      resource uuid REFERENCES database_resources ON DELETE CASCADE,
      started timestamptz, finished timestamptz NOT NULL,
      exit_code integer, out_of_memory boolean NOT NULL, asked boolean, error text,
      -- How often in a row it ended like this. The output is of the last time.
      times integer NOT NULL DEFAULT 1, encrypted_output text,
      FOREIGN KEY(project,service) REFERENCES services(project_slug,slug) ON UPDATE CASCADE ON DELETE CASCADE
    );
    CREATE INDEX container_ends_app ON container_ends(project,application,finished DESC);
    CREATE INDEX container_ends_resource ON container_ends(resource,finished DESC);
    CREATE INDEX container_ends_container ON container_ends(connector_id,container_id,finished DESC);
    INSERT INTO migrations(version) VALUES(53);
  `)
}

/** How many are kept for each app, and for how long. */
export const keptEnds = { count: 20, days: 14 }
const name = z.string().min(1).max(256)
const end = z.object({
  container: z.string().regex(/^[a-f0-9]{64}$/),
  name,
  image: z.string().max(1024).nullable(),
  project: name.nullable(),
  application: name.nullable(),
  started: z.string().datetime({ offset: true }).nullable(),
  finished: z.string().datetime({ offset: true }),
  exit_code: z.number().int().nullable(),
  out_of_memory: z.boolean(),
  /** Someone or something asked it to stop. Null when nobody saw that. */
  asked: z.boolean().nullable(),
  error: z.string().max(1000).nullable(),
  /** Null when it could not be read any more. */
  output: z.string().max(70000).nullable(),
})
export type ContainerEnd = z.infer<typeof end>
const databaseName = new RegExp(
  `^kloud-(?:${Object.keys(databaseEngines).join('|')})-([0-9a-f]{8}-[0-9a-f-]{27})$`,
)
/** Whose container it was, or null when it does not belong to a project. */
async function ownerOf(db: Database, connector: string, item: ContainerEnd) {
  const none = { project: null, service: null, application: null }
  const resource = databaseName.exec(item.name)?.[1]
  if (resource)
    return (
      await db.query(
        'SELECT 1 FROM database_resources WHERE id=$1 AND connector_id=$2',
        [resource, connector],
      )
    ).rowCount
      ? { ...none, resource }
      : null
  if (item.project && item.application) {
    // An app that moved to another project keeps the labels it started with.
    const service = (
      await db.query(
        'SELECT project_slug AS project,slug AS service FROM services WHERE COALESCE(runtime_project,project_slug)=$1 AND COALESCE(runtime_service,slug)=$2',
        [item.project, item.application],
      )
    ).rows[0]
    if (service)
      return { ...service, application: service.service, resource: null }
    const project = (
      await db.query('SELECT slug FROM projects WHERE slug=$1', [item.project])
    ).rows[0]
    return (
      project && {
        ...none,
        project: project.slug,
        application: item.application,
        resource: null,
      }
    )
  }
  const assigned = (
    await db.query(
      'SELECT a.project_slug AS project,a.application,s.slug AS service FROM assignments a LEFT JOIN services s ON s.project_slug=a.project_slug AND s.slug=a.application WHERE a.connector_id=$1 AND a.container_id=$2',
      [connector, item.container],
    )
  ).rows[0]
  return assigned ? { ...assigned, resource: null } : null
}

export async function keepEnd(connector: string, item: ContainerEnd) {
  return transaction(async (db) => {
    // One after another for each server, so that repeats are counted right.
    await db.query('SELECT 1 FROM connectors WHERE id=$1 FOR UPDATE', [
      connector,
    ])
    const owner = await ownerOf(db, connector, item)
    if (!owner) return false
    const last = (
      await db.query(
        `SELECT id,exit_code,out_of_memory,asked,(finished>=$3::timestamptz OR started=$4::timestamptz) AS known,finished>$3::timestamptz-interval '10 minutes' AS recent
         FROM container_ends WHERE connector_id=$1 AND container_id=$2 ORDER BY finished DESC LIMIT 1`,
        [connector, item.container, item.finished, item.started],
      )
    ).rows[0]
    if (last?.known) return true
    const output = item.output === null ? null : seal(item.output)
    // One that restarts again and again would push out everything else.
    if (
      last?.recent &&
      !last.asked &&
      !item.asked &&
      last.exit_code === item.exit_code &&
      last.out_of_memory === item.out_of_memory
    ) {
      await db.query(
        'UPDATE container_ends SET times=times+1,started=$2,finished=$3,error=$4,encrypted_output=COALESCE($5,encrypted_output) WHERE id=$1',
        [last.id, item.started, item.finished, item.error, output],
      )
      return true
    }
    await db.query(
      `INSERT INTO container_ends(id,connector_id,container_id,name,image,project,service,application,resource,started,finished,exit_code,out_of_memory,asked,error,encrypted_output)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [
        randomUUID(),
        connector,
        item.container,
        item.name,
        item.image,
        owner.project,
        owner.service,
        owner.application,
        owner.resource,
        item.started,
        item.finished,
        item.exit_code,
        item.out_of_memory,
        item.asked,
        item.error,
        output,
      ],
    )
    await db.query(
      `DELETE FROM container_ends WHERE finished<now()-make_interval(days=>$5) OR id IN (
        SELECT id FROM container_ends WHERE project IS NOT DISTINCT FROM $1 AND application IS NOT DISTINCT FROM $2 AND resource IS NOT DISTINCT FROM $3
        ORDER BY finished DESC OFFSET $4)`,
      [
        owner.project,
        owner.application,
        owner.resource,
        keptEnds.count,
        keptEnds.days,
      ],
    )
    return true
  })
}

export const endsWorker = new Hono()
endsWorker.post('/connectors/ended/report', async (c) => {
  const value = c.req
    .header('authorization')
    ?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1]
  const connector = value
    ? ((
        await pool.query(
          'SELECT id FROM connectors WHERE token=$1 AND NOT revoked',
          [digest(value)],
        )
      ).rows[0]?.id as string | undefined)
    : undefined
  if (!connector) return c.json({ error: 'Invalid connector credential' }, 401)
  return c.json({
    kept: await keepEnd(connector, end.parse(await c.req.json())),
  })
})

// The same rule as for the live log of a container.
const mayRead = `($2::boolean OR EXISTS(SELECT 1 FROM container_grants g WHERE g.user_id=$3 AND g.project_slug=$1 AND g.capability='logs'
  AND (g.kind='all' OR (g.connector_id=e.connector_id AND ((g.kind='id' AND g.target=e.container_id) OR (g.kind='name' AND g.target=e.name))))))`
const shown = `e.id,e.name,e.image,e.started,e.finished,e.exit_code,e.out_of_memory,e.asked,e.error,e.times,c.name AS server,
  NOT EXISTS(SELECT 1 FROM inventory i WHERE i.connector_id=e.connector_id AND i.container_id=e.container_id) AS removed`
export const containerEnds = new Hono<Env>()
containerEnds.use('/projects/:project/ended', requireUser)
containerEnds.use('/projects/:project/ended/*', requireUser)
containerEnds.get('/projects/:project/ended', async (c) => {
  const project = c.req.param('project')
  const user = c.get('user')
  const query = z
    .union([
      z.object({ database: z.string().uuid() }),
      z.object({ service: name }),
    ])
    .parse(c.req.query())
  if ('database' in query) {
    await demandDatabase(user, project, 'read', query.database)
    return c.json({
      kept: keptEnds,
      // Empty when the server has to be updated first.
      watching: !!(
        await pool.query(
          "SELECT 1 FROM database_resources r JOIN connectors c ON c.id=r.connector_id WHERE r.id=$1 AND 'ended-v1'=ANY(c.capabilities)",
          [query.database],
        )
      ).rowCount,
      ends: (
        await pool.query(
          `SELECT ${shown} FROM container_ends e JOIN connectors c ON c.id=e.connector_id WHERE e.resource=$1 ORDER BY e.finished DESC`,
          [query.database],
        )
      ).rows,
    })
  }
  const access = await projectAccess(user, project)
  return c.json({
    kept: keptEnds,
    watching: !(
      await pool.query(
        `SELECT 1 FROM connectors c WHERE NOT 'ended-v1'=ANY(c.capabilities) AND c.id=(SELECT v.connector_id FROM service_revisions v WHERE v.project=$1 AND v.service=$2 ORDER BY v.revision_number DESC LIMIT 1)`,
        [project, query.service],
      )
    ).rowCount,
    ends: (
      await pool.query(
        `SELECT ${shown} FROM container_ends e JOIN connectors c ON c.id=e.connector_id WHERE e.project=$1 AND e.application=$4 AND ${mayRead} ORDER BY e.finished DESC`,
        [project, access.can_manage_access, user.id, query.service],
      )
    ).rows,
  })
})
containerEnds.get('/projects/:project/ended/:id', async (c) => {
  const { project, id } = c.req.param()
  const user = c.get('user')
  const access = await projectAccess(user, project)
  const row = (
    await pool.query(
      `SELECT e.resource,e.encrypted_output,(e.project=$1 AND ${mayRead}) AS allowed FROM container_ends e WHERE e.id=$4`,
      [project, access.can_manage_access, user.id, z.string().uuid().parse(id)],
    )
  ).rows[0]
  if (row?.resource) await demandDatabase(user, project, 'read', row.resource)
  else if (!row?.allowed)
    throw new HTTPException(404, { message: 'This log is no longer kept' })
  return c.json({
    output: row.encrypted_output ? unseal(row.encrypted_output) : null,
  })
})
