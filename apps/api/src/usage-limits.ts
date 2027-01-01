/** When an app uses more than someone wants it to. These only warn. */
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { requireUser, type Env } from './auth.js'
import { demandDatabase } from './database-permissions.js'
import { inventoryQuery } from './dashboard.js'
import { pool } from './db.js'
import { demandConnector, permissionTransaction } from './permissions.js'
import { demandService } from './service-permissions.js'

type Database = Pick<PoolClient, 'query'>
export async function migrateUsageLimits(db: Database) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=54')).rowCount)
    return
  await db.query(`
    ALTER TABLE services ADD COLUMN memory_warning bigint;
    ALTER TABLE database_resources ADD COLUMN memory_warning bigint;
    ALTER TABLE connectors ADD COLUMN volumes jsonb, ADD COLUMN volumes_measured timestamptz,
      -- Percent of the storage of the server that one volume may use.
      ADD COLUMN volume_warning integer NOT NULL DEFAULT 20 CHECK(volume_warning BETWEEN 1 AND 100);
    INSERT INTO migrations(version) VALUES(54);
  `)
}

export interface ServerStorage {
  sizes: Map<string, number>
  total: number | null
  percent: number
  measured: Date | null
}
export async function serverStorage(db: Database) {
  const rows = (
    await db.query(
      "SELECT id,volumes,volumes_measured,volume_warning,(metrics->>'disk_total')::float8 AS total FROM connectors WHERE NOT revoked",
    )
  ).rows
  return new Map<string, ServerStorage>(
    rows.map((row) => [
      row.id,
      {
        sizes: new Map(
          (row.volumes ?? []).map((item: any) => [item.name, item.size]),
        ),
        total: row.total,
        percent: row.volume_warning,
        measured: row.volumes_measured,
      },
    ]),
  )
}
export interface Volume {
  name: string
  size: number
  /** Percent of the storage of its server, when that is known. */
  share: number | null
  limit: number
  over: boolean
}
const describe = (name: string, size: number, server: ServerStorage) => {
  const share = server.total ? (size / server.total) * 100 : null
  return {
    name,
    size,
    share,
    limit: server.percent,
    over: share !== null && share > server.percent,
  }
}
/** The volumes of these containers, each once. */
export function volumesOf(
  containers: { connector_id: string; data: { volumes?: string[] } }[],
  servers: Map<string, ServerStorage>,
): Volume[] {
  const found = new Map<string, Volume>()
  for (const { connector_id, data } of containers) {
    const server = servers.get(connector_id)
    for (const name of data.volumes ?? []) {
      const size = server?.sizes.get(name)
      if (size !== undefined)
        found.set(`${connector_id} ${name}`, describe(name, size, server!))
    }
  }
  return [...found.values()].sort((a, b) => b.size - a.size)
}
/** Every volume of one server, also those that nothing uses any more. */
export async function volumesOn(db: Database, connector: string) {
  const server = (await serverStorage(db)).get(connector)
  if (!server) throw new HTTPException(404, { message: 'Server not found' })
  const users = new Map<string, any[]>()
  for (const row of (
    await db.query(
      `SELECT i.project,i.application,i.data->>'name' AS container,i.data->'volumes' AS volumes,s.name AS service,r.id AS resource,r.name AS database
       FROM (${inventoryQuery}) i LEFT JOIN services s ON s.project_slug=i.project AND s.slug=i.application
       LEFT JOIN database_resources r ON i.data->>'name'='kloud-'||r.engine||'-'||r.id
       WHERE i.connector_id=$1 AND i.data ? 'volumes'`,
      [connector],
    )
  ).rows)
    for (const name of row.volumes)
      users.set(name, [...(users.get(name) ?? []), row])
  return {
    measured: server.measured,
    total: server.total,
    limit: server.percent,
    volumes: [...server.sizes]
      .map(([name, size]) => ({
        ...describe(name, size, server),
        used_by: (users.get(name) ?? []).map((row) => ({
          name: row.database ?? row.service ?? row.container,
          app: row.resource
            ? { type: 'database', project: row.project, id: row.resource }
            : row.service
              ? {
                  type: 'service',
                  project: row.project,
                  slug: row.application,
                }
              : null,
        })),
      }))
      .sort((a, b) => b.size - a.size),
  }
}

const memory = z
  .object({
    bytes: z
      .number()
      .int()
      .min(1024 * 1024)
      .max(2 ** 50)
      .nullable(),
  })
  .strict()
export const usageLimits = new Hono<Env>()
usageLimits.use('/projects/*', requireUser)
usageLimits.use('/connectors/:connector/volumes', requireUser)
usageLimits.put(
  '/projects/:project/services/:service/memory-warning',
  async (c) => {
    const { bytes } = memory.parse(await c.req.json())
    const { project, service } = c.req.param()
    await permissionTransaction(c.get('user'), async (db, actor) => {
      await demandService(actor, project, 'update', service, db)
      const updated = await db.query(
        'UPDATE services SET memory_warning=$3 WHERE project_slug=$1 AND slug=$2',
        [project, service, bytes],
      )
      if (!updated.rowCount)
        throw new HTTPException(404, { message: 'App not found' })
    })
    return c.json({ saved: true })
  },
)
usageLimits.put(
  '/projects/:project/databases/:id/memory-warning',
  async (c) => {
    const { bytes } = memory.parse(await c.req.json())
    const project = c.req.param('project')
    const id = z.string().uuid().parse(c.req.param('id'))
    await permissionTransaction(c.get('user'), async (db, actor) => {
      await demandDatabase(actor, project, 'manage', id, db)
      await db.query(
        'UPDATE database_resources SET memory_warning=$2 WHERE id=$1',
        [id, bytes],
      )
    })
    return c.json({ saved: true })
  },
)
usageLimits.get('/connectors/:connector/volumes', async (c) => {
  const id = z.string().uuid().parse(c.req.param('connector'))
  demandConnector(c.get('user'), 'inventory.manage', id)
  return c.json(await volumesOn(pool, id))
})
usageLimits.put('/connectors/:connector/volumes', async (c) => {
  const { percent } = z
    .object({ percent: z.number().int().min(1).max(100) })
    .strict()
    .parse(await c.req.json())
  const id = z.string().uuid().parse(c.req.param('connector'))
  await permissionTransaction(c.get('user'), async (db, actor) => {
    demandConnector(actor, 'connectors.manage', id)
    const updated = await db.query(
      'UPDATE connectors SET volume_warning=$2 WHERE id=$1 AND NOT revoked',
      [id, percent],
    )
    if (!updated.rowCount)
      throw new HTTPException(404, { message: 'Server not found' })
  })
  return c.json({ saved: true })
})
