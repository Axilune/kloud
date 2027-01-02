/**
 * Renames a project, or deletes it with everything in it and says beforehand
 * what that is.
 */
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import {
  databaseContainer,
  databaseEngines,
  type DatabaseEngine,
} from '@kloud/protocol/databases'
import type { MeasuredVolume } from '@kloud/protocol'
import { requireUser, type Env, type User } from './auth.js'
import { sweepCertificates } from './certificates.js'
import { sweepCloudflare } from './cloudflare-tunnels.js'
import { connectorRpc } from './connector-rpc.js'
import { inventoryQuery } from './dashboard.js'
import { pool } from './db.js'
import { demandProjectOwner, permissionTransaction } from './permissions.js'
import { appServers, removeContainers } from './services.js'
import { forgetVolume } from './storage.js'

type Database = Pick<PoolClient, 'query'>
const volumeBody = z
  .object({ server: z.uuid(), name: z.string().min(1).max(256) })
  .strict()
export const deleteProjectBody = z
  .object({
    /** What the person saw in the list, so that nothing else goes along. */
    apps: z.array(z.string().max(100)).max(1000),
    databases: z.array(z.uuid()).max(1000),
    volumes: z.array(volumeBody).max(1000).default([]),
  })
  .strict()

const listed = (names: string[]) =>
  new Intl.ListFormat('en', { type: 'conjunction' }).format([...new Set(names)])
const rows = async (db: Database, sql: string, values: unknown[]) =>
  (await db.query(sql, values)).rows

/** Work that would put back what is being removed, or that would be cut off. */
async function busy(db: Database, project: string, since: Date | null = null) {
  const found = await rows(
    db,
    `SELECT s.name,'deploy' AS kind FROM service_runs r JOIN service_revisions v ON v.id=r.revision JOIN services s ON s.project_slug=v.project AND s.slug=v.service
       WHERE v.project=$1 AND (r.status='running' OR r.started>$2)
     UNION SELECT s.name,'deploy' FROM deployment_builds b JOIN deployments d ON d.id=b.deployment_id JOIN services s ON s.project_slug=d.project AND s.slug=d.application
       WHERE d.project=$1 AND (b.status='running' OR b.started>$2)
     UNION SELECT r.name,'job' FROM database_jobs j JOIN database_resources r ON r.id=j.resource
       WHERE r.project=$1 AND (j.state='running' OR (j.started>$2 AND j.kind IN ('create','restore','import','update','start')))
     UNION SELECT COALESCE(s.name,r.name),'move' FROM app_moves m LEFT JOIN services s ON s.project_slug=m.project AND s.slug=m.service LEFT JOIN database_resources r ON r.id=m.resource
       WHERE COALESCE(s.project_slug,r.project)=$1
     UNION SELECT COALESCE(s.name,r.name),'move' FROM server_moves m LEFT JOIN services s ON s.project_slug=m.project AND s.slug=m.service LEFT JOIN database_resources r ON r.id=m.resource
       WHERE COALESCE(s.project_slug,r.project)=$1 AND m.state='running'
     ORDER BY 1`,
    [project, since],
  )
  const of = (kind: string) =>
    found.filter((row) => row.kind === kind).map((row) => row.name as string)
  return [
    of('deploy').length &&
      `${listed(of('deploy'))} is being deployed. Wait until that is done.`,
    of('job').length &&
      `${listed(of('job'))} is busy, for example with a backup. Wait until that is done.`,
    of('move').length &&
      `${listed(of('move'))} is being moved. Wait until that is done.`,
  ].filter((item): item is string => !!item)
}

/** Backup places of this project that databases of other projects still use. */
const borrowed = (db: Database, project: string) =>
  rows(
    db,
    `SELECT d.id,d.name,d.built_in,d.connector_id,r.id AS resource,r.name AS database,r.project FROM backup_destinations d JOIN database_resources r ON r.project<>d.project
     WHERE d.project=$1 AND (EXISTS(SELECT 1 FROM database_archives a WHERE a.destination=d.id AND a.resource=r.id AND a.state='complete')
       OR EXISTS(SELECT 1 FROM backup_policies b WHERE b.resource=r.id AND b.config->'destinations' @> jsonb_build_array(jsonb_build_object('destination',d.id::text))))
     ORDER BY r.name`,
    [project],
  )

interface Volume {
  server: string
  server_name: string
  name: string
  app: string
  size: number | null
  /** Why it has to stay, if it does. */
  stays: string | null
}
/** Storage that only this project has. */
async function volumesOf(db: Database, project: string): Promise<Volume[]> {
  const [servers, uses, history, kept] = await Promise.all([
    rows(
      db,
      `SELECT id,name,volumes,'volumes-v1'=ANY(capabilities) AS able,(seen IS NULL OR seen<now()-interval '20 seconds') AS stale FROM connectors WHERE NOT revoked`,
      [],
    ),
    rows(
      db,
      `SELECT i.connector_id,v.name,bool_and(i.project IS NOT DISTINCT FROM $1 AND i.assignment='label') AS mine,
         min(COALESCE(r.name,s.name,i.application)) AS app
       FROM (${inventoryQuery}) i CROSS JOIN LATERAL jsonb_array_elements_text(i.data->'volumes') v(name)
       LEFT JOIN services s ON s.project_slug=i.project AND s.slug=i.application
       LEFT JOIN database_resources r ON i.data->>'name'='kloud-'||r.engine||'-'||r.id
       WHERE i.data ? 'volumes' GROUP BY i.connector_id,v.name`,
      [project],
    ),
    rows(
      db,
      'SELECT connector_id,name,app_name,project,shared FROM volume_history',
      [],
    ),
    rows(
      db,
      `SELECT m.from_connector AS connector_id,jsonb_array_elements_text(m.kept->'volumes') AS name FROM server_moves m
       LEFT JOIN database_resources r ON r.id=m.resource WHERE m.state='done' AND COALESCE(m.project,r.project)=$1`,
      [project],
    ),
  ])
  const key = (row: { connector_id: string; name: string }) =>
    `${row.connector_id} ${row.name}`
  const used = new Map(uses.map((row) => [key(row), row]))
  const copies = new Set(kept.map(key))
  const before = new Map(history.map((row) => [key(row), row]))
  const result: Volume[] = []
  for (const server of servers) {
    const measured = new Map<string, MeasuredVolume>(
      (server.volumes ?? []).map((item: MeasuredVolume) => [item.name, item]),
    )
    const names = new Set(
      [...uses, ...history, ...kept]
        .filter((row) => row.connector_id === server.id)
        .map((row) => row.name as string),
    )
    for (const name of names) {
      const id = `${server.id} ${name}`
      const now = used.get(id),
        last = before.get(id),
        item = measured.get(name)
      if (item?.kloud || (now && !now.mine)) continue
      // Nobody gets to say that something is theirs when two projects had it.
      if (last && (last.shared || last.project !== project)) continue
      // Without a container of this project it has to be there, and be unused.
      if (!now && !(last && item && (item.used === false || copies.has(id))))
        continue
      result.push({
        server: server.id,
        server_name: server.name,
        name,
        app: now?.app ?? last.app_name,
        size: item?.size ?? null,
        stays: !server.able
          ? `Update the connector on ${server.name} first`
          : server.stale
            ? `${server.name} is offline`
            : null,
      })
    }
  }
  return result.sort(
    (a, b) => a.app.localeCompare(b.app) || a.name.localeCompare(b.name),
  )
}

async function read(db: Database, project: string) {
  const [
    services,
    databases,
    domains,
    containers,
    connections,
    volumes,
    places,
    waiting,
  ] = await Promise.all([
    rows(
      db,
      'SELECT slug,name FROM services WHERE project_slug=$1 ORDER BY name,slug',
      [project],
    ),
    rows(
      db,
      `SELECT r.id,r.name,r.engine,r.connector_id,
         (SELECT count(*)::int FROM database_archives a WHERE a.resource=r.id AND a.state='complete') AS backups,
         ARRAY(SELECT c.id FROM connectors c WHERE NOT c.revoked AND (c.id=r.connector_id OR EXISTS(SELECT 1 FROM server_moves m WHERE m.resource=r.id AND m.state='done' AND c.id IN (m.from_connector,m.to_connector)))) AS servers
       FROM database_resources r WHERE r.project=$1 ORDER BY r.name`,
      [project],
    ),
    rows(
      db,
      `SELECT config->>'hostname' AS hostname,config->>'path' AS path FROM service_domains WHERE project=$1 ORDER BY 1,2`,
      [project],
    ),
    rows(
      db,
      `SELECT i.connector_id,i.assignment,i.data->>'name' AS name,i.data->>'project' AS started_project,i.application,
         jsonb_array_length(COALESCE(i.data->'folders','[]'))>0 AS folders,(s.slug IS NULL AND r.id IS NULL) AS leftover
       FROM (${inventoryQuery}) i LEFT JOIN services s ON s.project_slug=i.project AND s.slug=i.application
       LEFT JOIN database_resources r ON i.data->>'name'='kloud-'||r.engine||'-'||r.id
       WHERE i.project=$1 ORDER BY 3`,
      [project],
    ),
    rows(
      db,
      'SELECT name FROM dns_providers WHERE owner_project=$1 ORDER BY name',
      [project],
    ),
    volumesOf(db, project),
    borrowed(db, project),
    busy(db, project),
  ])
  // Kept by mistake when their app was deleted, and still of this project.
  const leftovers = containers.filter(
    (row) => row.assignment === 'label' && row.leftover,
  )
  const problems = [...waiting]
  const elsewhere = places.filter((row) => !row.built_in)
  if (elsewhere.length)
    problems.push(
      `${listed(elsewhere.map((row) => row.database))} moved to another project, but still keeps backups in ${listed(elsewhere.map((row) => row.name))} of this one. Delete those backups and their schedule first.`,
    )
  const needed = new Set<string>([
    ...(
      await Promise.all(services.map((row) => appServers(project, row.slug)))
    ).flat(),
    ...databases.flatMap((row) => row.servers as string[]),
    ...leftovers.map((row) => row.connector_id as string),
  ])
  const servers = await rows(
    db,
    `SELECT id,name,(seen IS NULL OR seen<now()-interval '20 seconds') AS stale,'remove-database-v1'=ANY(capabilities) AS able FROM connectors WHERE id=ANY($1::uuid[]) AND NOT revoked ORDER BY name`,
    [[...needed]],
  )
  const away = servers.filter((row) => row.stale).map((row) => row.name)
  if (away.length)
    problems.push(
      `${listed(away)} is offline, so its containers would keep running unseen. Connect it again, or remove it from Kloud if it is gone.`,
    )
  const withDatabases = new Set(databases.flatMap((row) => row.servers))
  const old = servers
    .filter((row) => !row.stale && !row.able && withDatabases.has(row.id))
    .map((row) => row.name)
  if (old.length)
    problems.push(
      `Update the connector on ${listed(old)} first. This version cannot remove databases.`,
    )
  return {
    services: services as { slug: string; name: string }[],
    databases: databases as {
      id: string
      name: string
      engine: DatabaseEngine
      backups: number
      servers: string[]
    }[],
    domains: domains.map(
      (row) => row.hostname + (row.path === '/' ? '' : row.path),
    ) as string[],
    leftovers: leftovers as {
      connector_id: string
      name: string
      started_project: string
      application: string
    }[],
    assigned: containers
      .filter((row) => row.assignment === 'manual')
      .map((row) => row.name as string),
    folders: containers.some(
      (row) => row.assignment === 'label' && row.folders,
    ),
    connections: connections.map((row) => row.name as string),
    volumes,
    problems,
  }
}

const sameList = (a: string[], b: string[]) =>
  a.length === b.length && a.every((item) => b.includes(item))

async function remove(
  user: User,
  project: string,
  body: z.infer<typeof deleteProjectBody>,
) {
  const { name } = await demandProjectOwner(user, project)
  const plan = await read(pool, project)
  const demandSame = (apps: string[], databases: string[]) => {
    if (!sameList(apps, body.apps) || !sameList(databases, body.databases))
      throw new HTTPException(409, {
        message:
          'The apps in this project changed in the meantime. Look at the list again.',
      })
  }
  demandSame(
    plan.services.map((row) => row.slug),
    plan.databases.map((row) => row.id),
  )
  if (plan.problems.length)
    throw new HTTPException(409, { message: plan.problems.join(' ') })
  const volumes = body.volumes.map((wanted) => {
    const found = plan.volumes.find(
      (item) => item.server === wanted.server && item.name === wanted.name,
    )
    if (!found || found.stays)
      throw new HTTPException(409, {
        message: `The volume ${wanted.name} cannot be deleted with this project. Look at the list again.`,
      })
    return found
  })
  const since = (await pool.query('SELECT clock_timestamp() AS now')).rows[0]
    .now as Date

  // Containers go first. While their server does not answer, the project stays.
  const all = async (work: Promise<unknown>[]) => {
    const failed = (await Promise.allSettled(work)).find(
      (item) => item.status === 'rejected',
    )
    if (!failed) return
    const reason = (failed as PromiseRejectedResult).reason
    throw new HTTPException(409, {
      message: `The project is still there, because a server could not remove all of its containers: ${reason instanceof Error ? reason.message : 'no answer'}. Try again.`,
    })
  }
  const leftovers = new Map(
    plan.leftovers.map((row) => [
      `${row.connector_id} ${row.started_project} ${row.application}`,
      row,
    ]),
  )
  await all([
    ...plan.services.map((row) => removeContainers(project, row.slug)),
    ...[...leftovers.values()].map(async (row) =>
      connectorRpc(row.connector_id, {
        kind: 'runtime',
        action: 'remove-app',
        project: row.started_project,
        application: row.application,
        network: project,
      }),
    ),
  ])
  await all(
    plan.databases.flatMap((row) =>
      row.servers.map(async (server) =>
        connectorRpc(
          server,
          {
            kind: 'runtime',
            action: 'remove-database',
            resource: row.id,
            network: project,
          },
          60000,
        ),
      ),
    ),
  )

  await permissionTransaction(user, async (db, actor) => {
    await demandProjectOwner(actor, project, db)
    await db.query('SELECT pg_advisory_xact_lock(842196)')
    const services = await rows(
      db,
      'SELECT slug FROM services WHERE project_slug=$1 FOR UPDATE',
      [project],
    )
    const databases = await rows(
      db,
      'SELECT id FROM database_resources WHERE project=$1 FOR UPDATE',
      [project],
    )
    demandSame(
      services.map((row) => row.slug),
      databases.map((row) => row.id),
    )
    const waiting = await busy(db, project, since)
    if (waiting.length)
      throw new HTTPException(409, {
        message: `${waiting.join(' ')} Then delete the project again.`,
      })
    const ids = databases.map((row) => row.id)
    for (const table of [
      'database_archives',
      'database_jobs',
      'backup_policies',
    ])
      await db.query(`DELETE FROM ${table} WHERE resource=ANY($1::uuid[])`, [
        ids,
      ])
    await db.query('DELETE FROM database_resources WHERE id=ANY($1::uuid[])', [
      ids,
    ])
    // The backup folder of a server goes along with a database that moved.
    for (const place of await borrowed(db, project)) {
      if (!place.built_in)
        throw new HTTPException(409, {
          message: `${place.database} still keeps backups in ${place.name} of this project`,
        })
      await db.query(
        `UPDATE backup_destinations d SET project=$2,built_in=NOT EXISTS(SELECT 1 FROM backup_destinations o WHERE o.project=$2 AND o.connector_id=d.connector_id AND o.built_in)
         WHERE id=$1 AND project=$3`,
        [place.id, place.project, project],
      )
      await db.query(
        'INSERT INTO backup_destination_databases(destination,resource) VALUES($1,$2) ON CONFLICT DO NOTHING',
        [place.id, place.resource],
      )
    }
    // Only notes about backups that failed or are gone can still be here.
    await db.query(
      'DELETE FROM database_archives a USING backup_destinations d WHERE d.id=a.destination AND d.project=$1',
      [project],
    )
    await db.query('DELETE FROM backup_destinations WHERE project=$1', [
      project,
    ])
    await db.query('DELETE FROM services WHERE project_slug=$1', [project])
    await db.query('DELETE FROM projects WHERE slug=$1', [project])
    await sweepCertificates(db)
  })
  await sweepCloudflare()

  // Last, because nothing can bring them back.
  const left: { name: string; server: string; reason: string }[] = []
  await Promise.all(
    volumes.map(async (volume) => {
      try {
        const answer = await connectorRpc(volume.server, {
          kind: 'runtime',
          action: 'remove-volume',
          name: volume.name,
        })
        if (answer?.problem) throw new Error(answer.problem)
        await forgetVolume(
          pool,
          volume.server,
          volume.name,
          answer?.deleted && {
            server: volume.server_name,
            size: volume.size,
            app: volume.app,
            project: name,
            by: user.username,
          },
        )
      } catch (error) {
        left.push({
          name: volume.name,
          server: volume.server_name,
          reason: error instanceof Error ? error.message : 'No answer',
        })
      }
    }),
  )
  return { deleted: true, left }
}

export const projectDeletion = new Hono<Env>()
projectDeletion.use('/projects/:project/deletion', requireUser)
projectDeletion.use('/projects/:project/delete', requireUser)
projectDeletion.get('/projects/:project/deletion', async (c) => {
  const project = c.req.param('project')
  await demandProjectOwner(c.get('user'), project)
  const plan = await read(pool, project)
  return c.json({
    apps: plan.services,
    databases: plan.databases.map((row) => ({
      id: row.id,
      name: row.name,
      kind: databaseEngines[row.engine].label,
      backups: row.backups,
      volume: databaseContainer(row.engine, row.id),
    })),
    domains: plan.domains,
    leftovers: plan.leftovers.map((row) => row.name),
    assigned: plan.assigned,
    folders: plan.folders,
    connections: plan.connections,
    volumes: plan.volumes,
    problems: plan.problems,
  })
})
projectDeletion.post('/projects/:project/delete', async (c) =>
  c.json(
    await remove(
      c.get('user'),
      c.req.param('project'),
      deleteProjectBody.parse(await c.req.json()),
    ),
  ),
)
// Outside of the administration, because people with a space use these too.
projectDeletion.use('/admin/projects/:project', requireUser)
projectDeletion.put('/admin/projects/:project', async (c) => {
  const body = z
    .object({ name: z.string().min(1).max(100) })
    .strict()
    .parse(await c.req.json())
  await permissionTransaction(c.get('user'), async (db, actor) => {
    await demandProjectOwner(actor, c.req.param('project'), db)
    if (
      !(
        await db.query(
          'UPDATE projects SET name=$2 WHERE slug=$1 RETURNING slug',
          [c.req.param('project'), body.name],
        )
      ).rowCount
    )
      throw new HTTPException(404, { message: 'Project not found' })
  })
  return c.json({ ok: true })
})

// From before projects could be deleted with what is in them: only empty ones.
projectDeletion.delete('/admin/projects/:project', async (c) => {
  const project = c.req.param('project')
  await demandProjectOwner(c.get('user'), project)
  if ((await read(pool, project)).leftovers.length)
    throw new HTTPException(409, {
      message: 'This project still has containers. Reload the page.',
    })
  await remove(c.get('user'), project, {
    apps: [],
    databases: [],
    volumes: [],
  })
  return c.json({ ok: true })
})
