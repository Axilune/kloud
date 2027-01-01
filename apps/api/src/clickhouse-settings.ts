/** What a person can change about a ClickHouse that Kloud runs. */
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import {
  clickhouseDefaults,
  type ClickhouseSettings,
} from '@kloud/protocol/databases'
import { requireUser, type Env, type User } from './auth.js'
import { demandDatabase } from './database-permissions.js'
import { pool } from './db.js'
import { permissionTransaction } from './permissions.js'
import { seal, unseal } from './platform-secrets.js'
import { enqueue } from './recovery.js'

type Database = Pick<PoolClient, 'query'>
export async function migrateClickhouseSettings(db: Database) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=55')).rowCount)
    return
  await db.query(`
    ALTER TABLE database_resources ADD COLUMN encrypted_settings text;
    ALTER TABLE database_jobs DROP CONSTRAINT IF EXISTS database_jobs_kind_check;
    ALTER TABLE database_jobs ADD CONSTRAINT database_jobs_kind_check CHECK(kind IN ('create','backup','restore','import','start','stop','restart','logs','test-destination','reconcile','tables','inspect','replace','export','delete-archive','configure','log-sizes','clear-logs'));
    INSERT INTO migrations(version) VALUES(55);
  `)
}
/** What a job can be changes with every feature, so the code checks it. */
export async function migrateDatabaseVersions(db: Database) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=56')).rowCount)
    return
  await db.query(`
    ALTER TABLE database_jobs DROP CONSTRAINT IF EXISTS database_jobs_kind_check;
    INSERT INTO migrations(version) VALUES(56);
  `)
}

const keep = z.union([
  z.enum(['default', 'off']),
  z.number().int().min(1).max(3650),
])
const optional = (most: number) => z.number().int().min(1).max(most).nullable()
const settingsBody: z.ZodType<ClickhouseSettings> = z
  .object({
    queries: keep,
    server: keep,
    level: z.enum(['warning', 'information', 'debug']).nullable(),
    memory_mb: optional(16 * 1024 * 1024),
    connections: optional(100000),
    concurrent: optional(100000),
    custom: z
      .string()
      .max(32768)
      .refine((text) => !text.includes('\0')),
  })
  .strict()
async function demandClickhouse(
  user: User,
  project: string,
  id: string,
  db: Database = pool,
) {
  await demandDatabase(user, project, 'manage', id, db as PoolClient)
  const row = (
    await db.query(
      `SELECT r.engine,r.encrypted_settings,'clickhouse-settings-v1'=ANY(c.capabilities) AS ready
       FROM database_resources r JOIN connectors c ON c.id=r.connector_id WHERE r.id=$1`,
      [id],
    )
  ).rows[0]
  if (row.engine !== 'clickhouse')
    throw new HTTPException(404, { message: 'This is not a ClickHouse' })
  return row
}
const path = '/projects/:project/databases/:id/settings'
export const clickhouse = new Hono<Env>()
clickhouse.use(path, requireUser)
clickhouse.use(`${path}/*`, requireUser)
clickhouse.get(path, async (c) => {
  const { project, id } = c.req.param()
  const row = await demandClickhouse(
    c.get('user'),
    project,
    z.string().uuid().parse(id),
  )
  const jobs = (
    await pool.query(
      "SELECT kind,state,log,result,finished FROM database_jobs WHERE resource=$1 AND kind IN ('configure','log-sizes','clear-logs') ORDER BY sequence DESC LIMIT 30",
      [id],
    )
  ).rows
  const measured = jobs.find((job) => job.result?.logs)
  const last = jobs.find((job) => job.kind !== 'log-sizes')
  return c.json({
    ready: row.ready,
    settings: row.encrypted_settings
      ? unseal(row.encrypted_settings)
      : clickhouseDefaults,
    logs: measured
      ? { ...measured.result.logs, measured: measured.finished }
      : null,
    busy: jobs.find((job) => ['queued', 'running'].includes(job.state))?.kind,
    last: last && { kind: last.kind, state: last.state, log: last.log },
  })
})
/** Adds one job, unless the same one is still waiting. */
async function start(
  user: User,
  project: string,
  id: string,
  kind: 'configure' | 'log-sizes' | 'clear-logs',
  config: object = {},
) {
  return permissionTransaction(user, async (db, actor) => {
    const row = await demandClickhouse(
      actor,
      project,
      z.string().uuid().parse(id),
      db,
    )
    if (!row.ready)
      throw new HTTPException(409, {
        message: 'Update the connector on this server first',
      })
    await db.query('SELECT 1 FROM database_resources WHERE id=$1 FOR UPDATE', [
      id,
    ])
    const busy = (
      await db.query(
        "SELECT id,kind FROM database_jobs WHERE resource=$1 AND kind IN ('configure','log-sizes','clear-logs') AND state IN ('queued','running') ORDER BY sequence DESC LIMIT 1",
        [id],
      )
    ).rows[0]
    if (busy && kind === 'log-sizes') return busy.id as string
    if (busy && busy.kind !== 'log-sizes')
      throw new HTTPException(409, {
        message: 'Wait until the last change is done',
      })
    return enqueue(db, actor, id, kind, randomUUID(), config)
  })
}
clickhouse.put(path, async (c) => {
  const settings = settingsBody.parse(await c.req.json())
  const { project, id } = c.req.param()
  // They can hold a password, so they are only readable in the job itself.
  const job = await start(c.get('user'), project, id, 'configure', {
    settings: seal(settings),
  })
  return c.json({ id: job }, 202)
})
clickhouse.post(`${path}/log-sizes`, async (c) => {
  const { project, id } = c.req.param()
  return c.json(
    { id: await start(c.get('user'), project, id, 'log-sizes') },
    202,
  )
})
clickhouse.post(`${path}/clear-logs`, async (c) => {
  const body = z
    .object({ logs: z.enum(['queries', 'server']) })
    .strict()
    .parse(await c.req.json())
  const { project, id } = c.req.param()
  return c.json(
    { id: await start(c.get('user'), project, id, 'clear-logs', body) },
    202,
  )
})
