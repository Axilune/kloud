/** Every volume a person may know about, and deleting those nothing uses. */
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import type { MeasuredVolume } from '@kloud/protocol'
import { requireUser, type Env, type User } from './auth.js'
import { connectorRpc } from './connector-rpc.js'
import { inventoryQuery } from './dashboard.js'
import { pool } from './db.js'
import {
  hasConnector,
  hasServer,
  permissionTransaction,
  visibleContainer,
} from './permissions.js'

type Database = Pick<PoolClient, 'query'>
export async function migrateStorage(db: Database) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=60')).rowCount)
    return
  await db.query(`
    -- Whose a volume was, for when its app is gone.
    CREATE TABLE volume_history (
      connector_id uuid NOT NULL REFERENCES connectors ON DELETE CASCADE, name text NOT NULL,
      project text REFERENCES projects ON DELETE SET NULL ON UPDATE CASCADE,
      app text NOT NULL, app_name text NOT NULL,
      -- More than one project had it, so it belongs to none of them.
      shared boolean NOT NULL DEFAULT false,
      seen timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(connector_id,name)
    );
    CREATE TABLE volume_deletions (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      server text NOT NULL, name text NOT NULL, size bigint NOT NULL, app_name text, project text,
      deleted_by text NOT NULL, deleted timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO migrations(version) VALUES(60);
  `)
}

/** The right existed in Kloud, but the database refused to store it. */
export async function migrateVolumeRight(db: Database) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=65')).rowCount)
    return
  await db.query(`
    ALTER TABLE users DROP CONSTRAINT users_capabilities_check;
    ALTER TABLE users ADD CONSTRAINT users_capabilities_check CHECK
      (capabilities <@ ARRAY['dns.manage','users.manage','projects.create','projects.manage','connectors.manage','connectors.operate','inventory.manage','volumes.delete','git.create','git.manage']::text[]);
    INSERT INTO migrations(version) VALUES(65);
  `)
}

/** Runs every minute, so that it still knows after an app was deleted. */
export async function rememberVolumes() {
  await pool.query(`
    INSERT INTO volume_history AS h(connector_id,name,project,app,app_name,shared)
    SELECT i.connector_id,v.name,min(i.project),min(COALESCE(r.id::text,i.application)),min(COALESCE(r.name,s.name,i.application)),count(DISTINCT i.project)>1
    FROM (${inventoryQuery}) i CROSS JOIN LATERAL jsonb_array_elements_text(i.data->'volumes') v(name)
    LEFT JOIN services s ON s.project_slug=i.project AND s.slug=i.application
    LEFT JOIN database_resources r ON i.data->>'name'='kloud-'||r.engine||'-'||r.id
    WHERE i.project IS NOT NULL AND i.application IS NOT NULL AND i.data ? 'volumes'
    GROUP BY i.connector_id,v.name
    ON CONFLICT(connector_id,name) DO UPDATE SET app=excluded.app,app_name=excluded.app_name,seen=now(),
      shared=h.shared OR excluded.shared OR h.project IS DISTINCT FROM excluded.project
    WHERE h.seen<now()-interval '1 hour' OR h.app<>excluded.app OR h.app_name<>excluded.app_name OR h.project IS DISTINCT FROM excluded.project`)
  await pool.query(
    "DELETE FROM volume_history WHERE seen<now()-interval '1 year'",
  )
}
/** An app that moves to another project takes its volumes along. */
export const moveVolumes = (
  db: Database,
  from: { project: string; app: string },
  to: { project: string; app: string },
) =>
  db.query(
    'UPDATE volume_history SET project=$3,app=$4 WHERE project=$1 AND app=$2 AND NOT shared',
    [from.project, from.app, to.project, to.app],
  )

interface UsedBy {
  name: string
  /** It belongs to a project that this person cannot open. */
  foreign: boolean
  app: {
    type: 'service' | 'database'
    project: string
    slug?: string
    id?: string
  } | null
  container: string
  running: boolean
}
interface VolumeRow {
  server: string
  name: string
  /** Null until the server measured it. */
  size: number | null
  share: number | null
  over: boolean
  /**
   * used: an app or container has it. hidden: a container that this person or
   * Kloud cannot see. unused: none. kloud: part of Kloud. kept: the old copy of
   * an app that moved to another server.
   */
  state: 'used' | 'hidden' | 'unused' | 'kloud' | 'kept'
  used_by: UsedBy[]
  last: { app: string; project: string | null } | null
  can_delete: boolean
}

export async function readStorage(user: User, db: Database = pool) {
  const all = hasServer(user, 'inventory.manage')
  const on = (server: string) => hasConnector(user, 'inventory.manage', server)
  const rows = async (sql: string, values: unknown[] = []) =>
    (await db.query(sql, values)).rows
  const [servers, containers, history, copies, managed] = await Promise.all([
    rows(
      `SELECT id,name,volumes,volumes_measured,volume_warning,(metrics->>'disk')::float8 AS used,(metrics->>'disk_total')::float8 AS total,
        'volumes-v1'=ANY(capabilities) AS able,(seen IS NULL OR seen<now()-interval '20 seconds') AS stale FROM connectors WHERE NOT revoked ORDER BY name`,
    ),
    rows(
      `SELECT inventory.connector_id,inventory.project,inventory.application,inventory.data->>'name' AS container,inventory.data->>'state' AS state,
        inventory.data->'volumes' AS volumes,inventory.data->'folders' AS folders,s.name AS service,r.id AS resource,r.name AS database,
        ($1::boolean OR inventory.connector_id=ANY($4::uuid[]) OR (inventory.project IS NOT NULL AND ${visibleContainer})) AS visible
       FROM (${inventoryQuery}) inventory LEFT JOIN services s ON s.project_slug=inventory.project AND s.slug=inventory.application
       LEFT JOIN database_resources r ON inventory.data->>'name'='kloud-'||r.engine||'-'||r.id
       WHERE inventory.data ? 'volumes' OR inventory.data ? 'folders'`,
      [all, hasServer(user, 'projects.manage'), user.id, user.servers ?? []],
    ),
    rows('SELECT * FROM volume_history'),
    rows(
      `SELECT from_connector AS connector_id,jsonb_array_elements_text(kept->'volumes') AS name FROM server_moves
       UNION ALL SELECT to_connector,jsonb_array_elements_text(made->'volumes') FROM server_moves WHERE state='running'`,
    ),
    rows(
      `SELECT p.slug,($2::boolean OR m.role='admin') AS manage FROM projects p LEFT JOIN memberships m ON m.project_slug=p.slug AND m.user_id=$1 WHERE $2::boolean OR m.role IS NOT NULL`,
      [user.id, hasServer(user, 'projects.manage')],
    ),
  ])
  const open = new Set<string>(managed.map((row) => row.slug))
  const mine = new Set<string>(
    managed.filter((row) => row.manage).map((row) => row.slug),
  )
  const key = (server: string, name: string) => `${server} ${name}`
  const last = new Map<string, any>(
    history.map((row) => [key(row.connector_id, row.name), row]),
  )
  const kept = new Set(copies.map((row) => key(row.connector_id, row.name)))
  const describe = (row: any): UsedBy => ({
    name: row.database ?? row.service ?? row.container,
    foreign: !!row.project && !open.has(row.project),
    app: !open.has(row.project)
      ? null
      : row.resource
        ? { type: 'database', project: row.project, id: row.resource }
        : row.service
          ? { type: 'service', project: row.project, slug: row.application }
          : null,
    container: row.container,
    running: row.state === 'running',
  })
  const users = new Map<string, any[]>(),
    folders = new Map<string, any[]>()
  for (const row of containers) {
    for (const name of row.volumes ?? []) {
      const id = key(row.connector_id, name)
      users.set(id, [...(users.get(id) ?? []), row])
    }
    for (const path of row.visible ? (row.folders ?? []) : []) {
      const id = key(row.connector_id, path)
      folders.set(id, [...(folders.get(id) ?? []), row])
    }
  }
  const volumes: VolumeRow[] = []
  for (const server of servers) {
    const measured = new Map<string, MeasuredVolume>(
      (server.volumes ?? []).map((item: MeasuredVolume) => [item.name, item]),
    )
    const names = new Set(measured.keys())
    for (const id of users.keys())
      if (id.startsWith(`${server.id} `)) names.add(id.slice(37))
    const anyone = hasConnector(user, 'volumes.delete', server.id)
    for (const name of names) {
      const id = key(server.id, name)
      const using = users.get(id) ?? []
      const visible = using.filter((row) => row.visible)
      const before = last.get(id)
      // Nobody gets to say that something is theirs when two projects had it.
      const owner = before && !before.shared ? before.project : null
      const own = !!owner && mine.has(owner)
      if (!on(server.id) && !visible.length && !(own && !using.length)) continue
      const item = measured.get(name)
      const state = item?.kloud
        ? 'kloud'
        : visible.length
          ? 'used'
          : using.length || item?.used
            ? 'hidden'
            : kept.has(id)
              ? 'kept'
              : 'unused'
      const share =
        item && server.total ? (item.size / server.total) * 100 : null
      volumes.push({
        server: server.id,
        name,
        size: item?.size ?? null,
        share,
        over: share !== null && share > server.volume_warning,
        state,
        used_by: visible.map(describe),
        last:
          before && (on(server.id) || own)
            ? { app: before.app_name, project: owner }
            : null,
        can_delete:
          state === 'unused' &&
          // An older connector does not say whether something uses it.
          item?.used === false &&
          server.able &&
          !server.stale &&
          (anyone || own),
      })
    }
  }
  const relevant = new Set([
    ...volumes.map((item) => item.server),
    ...[...folders.keys()].map((id) => id.slice(0, 36)),
  ])
  return {
    servers: servers
      .filter((server) => on(server.id) || relevant.has(server.id))
      .map((server) => ({
        id: server.id as string,
        name: server.name as string,
        measured: server.volumes_measured as Date | null,
        stale: server.stale as boolean,
        // How full the whole server is, is for those who look after it.
        used: on(server.id) ? (server.used as number | null) : null,
        total: on(server.id) ? (server.total as number | null) : null,
      })),
    volumes: volumes.sort((a, b) => (b.size ?? -1) - (a.size ?? -1)),
    folders: [...folders].map(([id, rows]) => ({
      server: id.slice(0, 36),
      path: id.slice(37),
      used_by: rows.map(describe),
    })),
    // Whether there are servers that this person looks after.
    everything: all || !!user.servers?.length,
  }
}

/** After a server deleted a volume, or said that it is gone. */
export async function forgetVolume(
  db: Database,
  connector: string,
  name: string,
  deleted?: {
    server: string
    size: number | null
    app: string | null
    project: string | null
    by: string
  } | null,
) {
  await db.query(
    `UPDATE connectors SET volumes=(SELECT COALESCE(jsonb_agg(v),'[]') FROM jsonb_array_elements(volumes) v WHERE v->>'name'<>$2) WHERE id=$1`,
    [connector, name],
  )
  await db.query(
    'DELETE FROM volume_history WHERE connector_id=$1 AND name=$2',
    [connector, name],
  )
  if (deleted)
    await db.query(
      'INSERT INTO volume_deletions(server,name,size,app_name,project,deleted_by) VALUES($1,$2,$3,$4,$5,$6)',
      [
        deleted.server,
        name,
        deleted.size ?? 0,
        deleted.app,
        deleted.project,
        deleted.by,
      ],
    )
}

export const storage = new Hono<Env>()
storage.use('/storage', requireUser)
storage.use('/storage/*', requireUser)
storage.get('/storage', async (c) => {
  const user = c.get('user')
  const result = await readStorage(user)
  return c.json({
    ...result,
    deleted: hasServer(user, 'volumes.delete')
      ? (
          await pool.query(
            'SELECT server,name,size::float8 AS size,app_name,deleted_by,deleted FROM volume_deletions ORDER BY id DESC LIMIT 20',
          )
        ).rows
      : [],
  })
})
storage.post('/storage/delete', async (c) => {
  const body = z
    .object({ server: z.uuid(), name: z.string().min(1).max(256) })
    .strict()
    .parse(await c.req.json())
  const find = async (user: User, db?: Database) => {
    const found = await readStorage(user, db)
    const volume = found.volumes.find(
      (item) => item.server === body.server && item.name === body.name,
    )
    // The same answer whether it is not there or not for this person to know.
    if (!volume) throw new HTTPException(404, { message: 'Volume not found' })
    if (!volume.can_delete)
      throw new HTTPException(volume.state === 'unused' ? 403 : 409, {
        message:
          volume.state === 'unused'
            ? 'You cannot delete this volume now. Its server has to be connected, and it has to be yours or you need the right to delete unused volumes.'
            : volume.state === 'kloud'
              ? 'This volume belongs to Kloud itself'
              : volume.state === 'kept'
                ? 'This is the old copy of an app that moved. Remove it on the page of that app.'
                : 'A container still uses this volume',
      })
    return {
      volume,
      server: found.servers.find((item) => item.id === body.server)!,
    }
  }
  await permissionTransaction(c.get('user'), async (db, actor) => {
    const { volume, server } = await find(actor, db)
    // The server looks again, and Docker refuses when something has it.
    const answer = await connectorRpc(body.server, {
      kind: 'runtime',
      action: 'remove-volume',
      name: body.name,
    })
    if (answer?.problem)
      throw new HTTPException(409, {
        message: `Nothing was deleted. ${answer.problem}.`,
      })
    await forgetVolume(
      db,
      body.server,
      body.name,
      answer?.deleted && {
        server: server.name,
        size: volume.size,
        app: volume.last?.app ?? null,
        project: volume.last?.project ?? null,
        by: actor.username,
      },
    )
  })
  return c.json({ deleted: true })
})
