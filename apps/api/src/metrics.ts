/** Memory, processor, disk and network over time, for servers and apps. */
import { Hono } from 'hono'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import type { Snapshot } from '@kloud/protocol'
import { databaseEngines } from '@kloud/protocol/databases'
import { listApps } from './apps.js'
import { requireUser, type Env } from './auth.js'
import { inventoryQuery } from './dashboard.js'
import { pool } from './db.js'
import { hasServer } from './permissions.js'

type Database = Pick<PoolClient, 'query'>
export async function migrateMetrics(db: Database) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=49')).rowCount)
    return
  await db.query(`
    ALTER TABLE connectors ADD COLUMN metrics jsonb;
    -- scope: '' is the whole server, then app:<project>/<slug>, database:<id>
    -- and other:<container name>. quarter: an average of 15 minutes.
    CREATE TABLE metrics (
      connector_id uuid NOT NULL REFERENCES connectors ON DELETE CASCADE,
      scope text NOT NULL, quarter boolean NOT NULL, at timestamptz NOT NULL,
      cpu real, memory bigint, memory_total bigint, disk bigint, disk_total bigint,
      cores integer, rx real, tx real,
      PRIMARY KEY(connector_id,scope,quarter,at)
    );
    CREATE INDEX metrics_age ON metrics(quarter,at);
    INSERT INTO migrations(version) VALUES(49);
  `)
}

interface Sum {
  count: number
  cpu: number
  memory: number
  rx: number
  tx: number
}
const nothing = (): Sum => ({ count: 0, cpu: 0, memory: 0, rx: 0, tx: 0 })
const add = (sum: Sum, item: Partial<Record<keyof Sum, number | null>>) => {
  sum.count++
  for (const key of ['cpu', 'memory', 'rx', 'tx'] as const)
    sum[key] += item[key] ?? 0
}
// Snapshots arrive every few seconds. They are added up here, so that the
// database only gets one write a minute for each server.
const waiting = new Map<
  string,
  { minute: number; server: Sum; containers: Map<string, Sum> }
>()
const databaseName = new RegExp(
  `^kloud-(?:${Object.keys(databaseEngines).join('|')})-([0-9a-f]{8}-[0-9a-f-]{27})$`,
)
/** Which line of the statistics a container belongs to. */
function scopeOf(row: {
  project: string | null
  application: string | null
  name: string
}) {
  if (row.project && row.application)
    return `app:${row.project}/${row.application}`
  const database = databaseName.exec(row.name)?.[1]
  return database ? `database:${database}` : `other:${row.name}`
}
const containerRows = (db: Database, connector: string | null) =>
  db
    .query(
      `SELECT connector_id,container_id,project,application,stale,data->>'name' AS name,data->>'state' AS state,
        (data->>'cpu')::float8 AS cpu,(data->>'memory')::float8 AS memory,(data->>'rx')::float8 AS rx,(data->>'tx')::float8 AS tx,(data->>'disk')::float8 AS disk
       FROM (${inventoryQuery}) inventory WHERE $1::uuid IS NULL OR connector_id=$1`,
      [connector],
    )
    .then((result) => result.rows)

export async function recordMetrics(
  db: Database,
  connector: string,
  snapshot: Snapshot,
  now = Date.now(),
) {
  const minute = Math.floor(now / 60000)
  const sums = waiting.get(connector) ?? {
    minute,
    server: nothing(),
    containers: new Map<string, Sum>(),
  }
  const due = sums.minute !== minute
  if (due) waiting.delete(connector)
  if (due && sums.server.count) {
    const scopes = new Map<string, Sum & { disk: number | null }>()
    for (const row of await containerRows(db, connector)) {
      const sum = sums.containers.get(row.container_id)
      if (!sum) continue
      const scope = scopeOf(row)
      const total = scopes.get(scope) ?? { ...nothing(), disk: null }
      for (const key of ['cpu', 'memory', 'rx', 'tx'] as const)
        total[key] += sum[key] / sums.server.count
      if (row.disk !== null) total.disk = (total.disk ?? 0) + row.disk
      scopes.set(scope, total)
    }
    const all = [...scopes.values()]
    const { count, cpu, memory } = sums.server
    const rows = [
      {
        scope: '',
        cpu: snapshot.server ? cpu / count : null,
        memory: snapshot.server ? Math.round(memory / count) : null,
        rx: all.reduce((sum, item) => sum + item.rx, 0),
        tx: all.reduce((sum, item) => sum + item.tx, 0),
        memory_total: snapshot.server?.memory_total,
        disk: snapshot.server?.disk,
        disk_total: snapshot.server?.disk_total,
        cores: snapshot.server?.cores,
      },
      ...[...scopes].map(([scope, { cpu, memory, rx, tx, disk }]) => ({
        scope,
        cpu,
        memory: Math.round(memory),
        rx,
        tx,
        disk,
      })),
    ]
    await db.query(
      `INSERT INTO metrics(connector_id,scope,quarter,at,cpu,memory,memory_total,disk,disk_total,cores,rx,tx)
       SELECT $1,scope,false,$2,cpu,memory,memory_total,disk,disk_total,cores,rx,tx
       FROM jsonb_to_recordset($3::jsonb) AS x(scope text,cpu real,memory bigint,memory_total bigint,disk bigint,disk_total bigint,cores integer,rx real,tx real)
       ON CONFLICT DO NOTHING`,
      [connector, new Date(sums.minute * 60000), JSON.stringify(rows)],
    )
    if (Math.floor(sums.minute / 15) !== Math.floor(minute / 15))
      await compact(db, connector, new Date(Math.floor(minute / 15) * 900000))
  }
  const current =
    due || !waiting.has(connector)
      ? { minute, server: nothing(), containers: new Map<string, Sum>() }
      : sums
  add(current.server, snapshot.server ?? {})
  for (const container of snapshot.containers) {
    if (container.state !== 'running') continue
    const sum = current.containers.get(container.id) ?? nothing()
    add(sum, container)
    current.containers.set(container.id, sum)
  }
  waiting.set(connector, current)
}
/** Turns finished quarters into one row each, and removes what is old. */
async function compact(db: Database, connector: string, before: Date) {
  await db.query(
    `INSERT INTO metrics(connector_id,scope,quarter,at,cpu,memory,memory_total,disk,disk_total,cores,rx,tx)
     SELECT connector_id,scope,true,date_bin('15 minutes',at,'2000-01-01'),avg(cpu),avg(memory)::bigint,max(memory_total),max(disk),max(disk_total),max(cores),avg(rx),avg(tx)
     FROM metrics WHERE connector_id=$1 AND NOT quarter AND at<$2 AND at>=$2::timestamptz-interval '2 hours'
     GROUP BY 1,2,4 ON CONFLICT DO NOTHING`,
    [connector, before],
  )
  await db.query(
    "DELETE FROM metrics WHERE connector_id=$1 AND (NOT quarter AND at<now()-interval '25 hours' OR quarter AND at<now()-interval '31 days')",
    [connector],
  )
}

const ranges = {
  hour: { quarter: false, span: '1 hour', step: '1 minute' },
  day: { quarter: false, span: '24 hours', step: '15 minutes' },
  month: { quarter: true, span: '30 days', step: '6 hours' },
}
export const metrics = new Hono<Env>()
metrics.use('/metrics', requireUser)
metrics.get('/metrics', async (c) => {
  const user = c.get('user')
  const query = z
    .object({
      range: z.enum(['hour', 'day', 'month']).default('hour'),
      space: z.string().uuid().optional(),
    })
    .parse(c.req.query())
  const { quarter, span, step } = ranges[query.range]
  const { apps, projects } = await listApps(user)
  // Everything on a server, also what is not in Kloud, is only for the people
  // who manage all servers. Everyone else sees the apps they can open.
  const all = !query.space && hasServer(user, 'inventory.manage')
  // The space of somebody who manages some servers shows those the same way.
  const managed = all
    ? null
    : query.space && user.servers?.length
      ? (((
          await pool.query(
            `SELECT limits->'servers' AS servers FROM spaces s WHERE id=$1 AND (limits->>'admin')::boolean
             AND EXISTS(SELECT 1 FROM space_members m WHERE m.space=s.id AND m.user_id=$2)`,
            [query.space, user.id],
          )
        ).rows[0]?.servers as string[] | undefined) ?? [])
      : []
  const on = (server: string) =>
    !managed || (managed.includes(server) && !!user.servers?.includes(server))
  const everything = !managed || managed.some(on)
  const spaces = new Map(
    projects.map((project: any) => [project.slug, project.space ?? null]),
  )
  const mine = new Map(
    apps
      .filter(
        (app) =>
          all ||
          ((spaces.get(app.project) ?? null) === (query.space ?? null) &&
            // Empty when this person may not look at its containers.
            (app.type === 'database' || app.memory !== null)),
      )
      .map((app) => [
        app.type === 'database'
          ? `database:${app.id}`
          : `app:${app.project}/${app.slug}`,
        app,
      ]),
  )
  const servers = (
    await pool.query(
      `SELECT id,name,metrics,(docker_seen IS NULL OR docker_seen<now()-interval '1 minute') AS away FROM connectors WHERE NOT revoked ORDER BY name`,
    )
  ).rows
  const names = new Map(servers.map((server) => [server.id, server.name]))
  const live = new Map<string, any>()
  const traffic = new Map<string, { rx: number; tx: number }>()
  for (const row of await containerRows(pool, null)) {
    if (row.stale) continue
    const scope = scopeOf(row)
    const server = traffic.get(row.connector_id) ?? { rx: 0, tx: 0 }
    server.rx += row.rx ?? 0
    server.tx += row.tx ?? 0
    traffic.set(row.connector_id, server)
    const app = mine.get(scope)
    if (!app && !on(row.connector_id)) continue
    if (!app && row.state !== 'running') continue
    const key = `${row.connector_id} ${scope}`
    const item = live.get(key) ?? {
      id: key,
      name: app?.name ?? row.name,
      app: app
        ? {
            type: app.type,
            id: 'id' in app ? app.id : undefined,
            project: app.project,
            slug: app.slug,
          }
        : null,
      kind:
        app?.kind ??
        (row.project ? 'In another space' : 'Not managed by Kloud'),
      server: names.get(row.connector_id),
      cpu: 0,
      memory: 0,
      rx: 0,
      tx: 0,
      disk: null,
    }
    for (const field of ['cpu', 'memory', 'rx', 'tx'] as const)
      item[field] += row[field] ?? 0
    if (row.disk !== null) item.disk = (item.disk ?? 0) + row.disk
    live.set(key, item)
  }
  const points = `date_bin($1::interval,at,'2000-01-01')`
  // The last minute is left out until every server had time to report it.
  const history = (
    await pool.query(
      everything
        ? `SELECT connector_id AS server,${points} AS at,avg(cpu)::float8 AS cpu,avg(memory)::float8 AS memory,max(disk)::float8 AS disk,avg(rx)::float8 AS rx,avg(tx)::float8 AS tx
           FROM metrics WHERE scope='' AND connector_id=ANY($4::uuid[]) AND quarter=$2 AND at>now()-$3::interval AND at<now()-interval '75 seconds' GROUP BY 1,2 ORDER BY 2`
        : // First one line for each moment, then the average of those.
          `SELECT NULL AS server,${points} AS at,avg(cpu)::float8 AS cpu,avg(memory)::float8 AS memory,max(disk)::float8 AS disk,avg(rx)::float8 AS rx,avg(tx)::float8 AS tx
           FROM (SELECT at,sum(cpu) AS cpu,sum(memory) AS memory,sum(disk) AS disk,sum(rx) AS rx,sum(tx) AS tx FROM metrics
             WHERE scope=ANY($4) AND quarter=$2 AND at>now()-$3::interval AND at<now()-interval '75 seconds' GROUP BY at) moments GROUP BY 2 ORDER BY 2`,
      everything
        ? [step, quarter, span, servers.map((server) => server.id).filter(on)]
        : [step, quarter, span, [...mine.keys()]],
    )
  ).rows
  return c.json({
    step:
      query.range === 'hour' ? 60 : query.range === 'day' ? 15 * 60 : 6 * 3600,
    servers: everything
      ? servers
          .filter((server) => on(server.id))
          .map((server) => ({
            id: server.id,
            name: server.name,
            away: server.away,
            now: server.metrics && {
              ...server.metrics,
              ...(traffic.get(server.id) ?? { rx: 0, tx: 0 }),
            },
          }))
      : null,
    history,
    apps: [...live.values()].sort((a, b) => b.memory - a.memory),
  })
})
