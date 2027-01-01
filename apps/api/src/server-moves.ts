/**
 * Moves an app or database to another server. The exact version and its storage
 * are copied while it runs. It only stops for what changed since, and starts
 * again where it was when anything goes wrong before visitors are switched.
 */
import { demandGateKept } from './gates.js'
import { demandWildcardServer } from './wildcards.js'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import type { DatabaseEngine } from '@kloud/protocol/databases'
import type { PlatformConfig } from '@kloud/protocol/platform'
import type { Ship, Shipment, ShipPayload } from '@kloud/protocol/ship'
import type { Guest } from '@kloud/protocol/spaces'
import { requireUser, type Env, type User } from './auth.js'
import { cloudflareApplied, followToServer } from './cloudflare-tunnels.js'
import { connectorRpc } from './connector-rpc.js'
import { usedPorts } from './database-public.js'
import { pool, transaction } from './db.js'
import { meshApplied, reserveRoutePort } from './mesh.js'
import { permissionTransaction, projectAccess } from './permissions.js'
import { seal, unseal } from './platform-secrets.js'
import { memoryOf, serverDestination } from './recovery.js'
import { routesHash } from './rollout-api.js'
import { startedNames } from './runtime-names.js'
import { closeRelay, openRelay, relayed } from './ship-relay.js'
import {
  demandRestrictions,
  demandServerAllowed,
  reserve,
} from './space-limits.js'

type Database = Pick<PoolClient, 'query'>
export async function migrateServerMoves(db: Database) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=51')).rowCount)
    return
  await db.query(`
    CREATE TABLE server_moves (
      id uuid PRIMARY KEY, project text, service text,
      resource uuid REFERENCES database_resources ON DELETE CASCADE,
      from_connector uuid NOT NULL REFERENCES connectors ON DELETE CASCADE,
      to_connector uuid NOT NULL REFERENCES connectors ON DELETE CASCADE,
      actor uuid REFERENCES users ON DELETE SET NULL,
      state text NOT NULL DEFAULT 'running' CHECK(state IN ('running','done','failed')),
      step text NOT NULL DEFAULT 'check', bytes bigint NOT NULL DEFAULT 0, total bigint,
      -- From here on the app belongs to the new server, and the old copy is kept.
      switched boolean NOT NULL DEFAULT false,
      stopped jsonb NOT NULL DEFAULT '[]',
      made jsonb NOT NULL DEFAULT '{"containers":[],"volumes":[]}',
      kept jsonb NOT NULL DEFAULT '{"containers":[],"volumes":[]}',
      error text, created timestamptz NOT NULL DEFAULT now(), finished timestamptz,
      FOREIGN KEY(project,service) REFERENCES services(project_slug,slug) ON DELETE CASCADE ON UPDATE CASCADE
    );
    ALTER TABLE app_moves ADD COLUMN server_move uuid REFERENCES server_moves ON DELETE CASCADE;
    -- Ways to an app besides the one in its domain: to the server it is moving
    -- to, and from a server where visitors arrived before.
    CREATE TABLE domain_paths (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      domain uuid NOT NULL REFERENCES service_domains ON DELETE CASCADE,
      kind text NOT NULL CHECK(kind IN ('prepare','entry')),
      connector_id uuid NOT NULL REFERENCES connectors ON DELETE CASCADE,
      mesh_port integer NOT NULL UNIQUE, created timestamptz NOT NULL DEFAULT now(),
      UNIQUE(domain,kind)
    );
    INSERT INTO migrations(version) VALUES(51);
  `)
}

/** Saves the seconds until these servers look for new routes by themselves. */
const hurry = (hosts: string[]) =>
  Promise.all(
    hosts.map((host) =>
      ask(host, { action: 'ship-rounds' }, 50000).catch(() => {}),
    ),
  )
const uuid = z.string().uuid()
const body = z
  .object({ to: uuid, confirm: z.boolean().default(false) })
  .strict()
type Item =
  | { kind: 'app'; project: string; service: string }
  | { kind: 'database'; project: string; id: string }
interface Copy {
  containers: string[]
  volumes: string[]
}
interface Row {
  id: string
  project: string | null
  service: string | null
  resource: string | null
  from_connector: string
  to_connector: string
  state: string
  step: string
  switched: boolean
  stopped: string[]
  made: Copy
  kept: Copy
}
const ask = (connector: string, ship: Ship, timeout = 175000) =>
  connectorRpc(connector, { kind: 'runtime', ...ship }, timeout)
/** For queries on the table server_moves. */
const itemIs = '(project=$1 AND service=$2 OR resource=$3)'
const keys = (item: Item) =>
  item.kind === 'app'
    ? [item.project, item.service, null]
    : [null, null, item.id]
const itemOf = async (db: Database, row: Row): Promise<Item | undefined> => {
  if (!row.resource)
    return { kind: 'app', project: row.project!, service: row.service! }
  const found = (
    await db.query('SELECT project FROM database_resources WHERE id=$1', [
      row.resource,
    ])
  ).rows[0]
  return found && { kind: 'database', project: found.project, id: row.resource }
}

async function demandManaged(db: Database, actor: User, item: Item) {
  const access = await projectAccess(actor, item.project, db as PoolClient)
  if (!access.can_manage_access)
    throw new HTTPException(403, {
      message: 'Only someone who manages this project can do this',
    })
}
/** Where it runs, and what its containers are called there. */
async function read(db: Database, item: Item) {
  if (item.kind === 'database') {
    const row = (
      await db.query(
        'SELECT name,slug,engine,connector_id,runtime_project,project FROM database_resources WHERE id=$1 AND project=$2 FOR UPDATE',
        [item.id, item.project],
      )
    ).rows[0]
    if (!row) throw new HTTPException(404, { message: 'Database not found' })
    return {
      name: row.name as string,
      connector: row.connector_id as string,
      engine: row.engine as DatabaseEngine,
      names: {
        project: (row.runtime_project ?? row.project) as string,
        application: row.slug as string,
        database: item.id,
      },
    }
  }
  const row = (
    await db.query(
      `SELECT s.name,COALESCE(r.connector_id,v.connector_id,d.connector_id) AS connector,v.encrypted_config FROM services s
       LEFT JOIN service_release_state r ON r.project=s.project_slug AND r.service=s.slug
       LEFT JOIN LATERAL (SELECT connector_id,encrypted_config FROM service_revisions WHERE project=s.project_slug AND service=s.slug ORDER BY revision_number DESC LIMIT 1) v ON true
       LEFT JOIN deployments d ON d.project=s.project_slug AND d.application=s.slug
       WHERE s.project_slug=$1 AND s.slug=$2 FOR UPDATE OF s`,
      [item.project, item.service],
    )
  ).rows[0]
  if (!row) throw new HTTPException(404, { message: 'App not found' })
  if (!row.connector)
    throw new HTTPException(409, {
      message: 'This app is not on a server yet. Choose one in its settings.',
    })
  const names = await startedNames(db, item.project, item.service)
  return {
    name: row.name as string,
    connector: row.connector as string,
    config: row.encrypted_config
      ? (unseal(row.encrypted_config) as PlatformConfig)
      : undefined,
    names: { project: names.project, application: names.service },
  }
}
type Found = Awaited<ReturnType<typeof read>>
interface Route {
  id: string
  hostname: string
  connector_id: string
  cloudflare_tunnel: string | null
  mesh_port: number | null
}
const routesTo = async (db: Database, item: Item, connector: string) =>
  item.kind === 'database'
    ? []
    : ((
        await db.query(
          "SELECT id,config->>'hostname' AS hostname,connector_id,cloudflare_tunnel,mesh_port FROM service_domains WHERE project=$1 AND service=$2 AND COALESCE(target_connector,connector_id)=$3 ORDER BY id",
          [item.project, item.service, connector],
        )
      ).rows as Route[])

/** What is in the way, and what the person should know before. */
async function plan(db: PoolClient, actor: User, item: Item, to: string) {
  const problems: string[] = []
  const changes: string[] = []
  const check = async (action: () => Promise<unknown>) => {
    await db.query('SAVEPOINT checked')
    try {
      await action()
      await db.query('RELEASE SAVEPOINT checked')
    } catch (error) {
      if (!(error instanceof HTTPException)) throw error
      await db.query('ROLLBACK TO SAVEPOINT checked')
      problems.push(error.message)
    }
  }
  await demandManaged(db, actor, item)
  const found = await read(db, item)
  if (found.connector === to)
    throw new HTTPException(400, { message: 'It already runs on that server' })
  const hosts = new Map(
    (
      await db.query(
        'SELECT id,name,revoked,capabilities FROM connectors WHERE id=ANY($1)',
        [[found.connector, to]],
      )
    ).rows.map((row) => [row.id as string, row]),
  )
  const old = hosts.get(found.connector),
    next = hosts.get(to)
  if (!next || next.revoked)
    throw new HTTPException(404, { message: 'Server not found' })
  for (const host of [old, next])
    if (!host?.capabilities.includes('ship-v1'))
      problems.push(`Update the connector on ${host?.name} first`)
  let guest: Guest | null = null
  await check(async () => {
    if (await demandServerAllowed(db, item.project, to))
      await demandRestrictions(db, to)
  })
  if (
    (await db.query(`SELECT 1 FROM app_moves WHERE ${itemIs}`, keys(item)))
      .rowCount
  )
    problems.push('It is being moved already')

  if (item.kind === 'database') {
    const busy = await db.query(
      "SELECT 1 FROM database_jobs WHERE resource=$1 AND state IN ('queued','running','unknown')",
      [item.id],
    )
    if (busy.rowCount)
      problems.push('Wait until the current work on this database is done')
    if (!next.capabilities.includes('databases-v1'))
      problems.push(`${next.name} is not set up for databases`)
    else if (
      !next.capabilities.includes('libsql-v1') &&
      (
        await db.query(
          "SELECT 1 FROM database_resources WHERE id=$1 AND engine='libsql'",
          [item.id],
        )
      ).rowCount
    )
      problems.push(`Update the connector on ${next.name} first`)
    // An older connector only knows the version that was there before these.
    else if (!next.capabilities.includes('database-versions-v1')) {
      const { version } = (
        await db.query(
          'SELECT version FROM database_resources WHERE id=$1 AND engine=$2',
          [item.id, 'postgres'],
        )
      ).rows[0] ?? { version: null }
      if (version && version !== '17.6')
        problems.push(`Update the connector on ${next.name} first`)
    }
    const open = (
      await db.query('SELECT port FROM database_public WHERE resource=$1', [
        item.id,
      ])
    ).rows[0]
    if (open) {
      if ((await usedPorts(db, to, item.id)).has(open.port))
        problems.push(`Port ${open.port} is already in use on ${next.name}`)
      changes.push(
        `From the internet it gets the address of ${next.name}, with the same port ${open.port}. Change that where you use it.`,
      )
    }
    changes.push(
      `Backups on the disk of ${old.name} stay there, and you can still download them while it is on. New ones are kept on ${next.name}.`,
    )
    await check(async () => {
      guest = await reserve(
        db,
        item.project,
        `database:${item.id}`,
        memoryOf(found.engine!),
      )
    })
  } else {
    const busy = await db.query(
      `SELECT 1 FROM service_runs r JOIN service_revisions v ON v.id=r.revision WHERE v.project=$1 AND v.service=$2 AND r.status IN ('queued','running')
       UNION ALL SELECT 1 FROM deployment_builds b JOIN deployments d ON d.id=b.deployment_id WHERE d.project=$1 AND d.application=$2 AND b.status IN ('queued','running')
       UNION ALL SELECT 1 FROM service_release_state WHERE project=$1 AND service=$2 AND paused`,
      [item.project, item.service],
    )
    if (busy.rowCount)
      problems.push('Wait until the current deployment is done')
    if (found.config?.runtime.command && !next.capabilities.includes('s3-v1'))
      problems.push(`Update the connector on ${next.name} first`)
    const routes = await routesTo(db, item, found.connector)
    for (const route of routes)
      if (!route.cloudflare_tunnel && route.connector_id !== to)
        await check(() => reserveRoutePort(db, route.connector_id, to))
    const here = routes.filter(
      (route) =>
        !route.cloudflare_tunnel && route.connector_id === found.connector,
    )
    if (here.length)
      changes.push(
        `Nothing changes in DNS. Visitors of ${[...new Set(here.map((route) => route.hostname))].join(', ')} still arrive at ${old.name}, which sends them on to ${next.name} over the private network. To switch ${old.name} off, go to Domains afterwards and let them arrive at ${next.name}.`,
      )
    if (routes.some((route) => route.cloudflare_tunnel))
      changes.push(
        `Its Cloudflare address moves to ${next.name} by itself, and can be away for up to a minute.`,
      )
    const ports = (
      await db.query(
        "SELECT (config->>'port')::int AS port,config->>'protocol' AS protocol FROM service_listeners WHERE project=$1 AND service=$2 AND connector_id=$3",
        [item.project, item.service, found.connector],
      )
    ).rows
    for (const { port, protocol } of ports) {
      const taken = await db.query(
        "SELECT 1 FROM service_listeners WHERE connector_id=$1 AND (config->>'port')::int=$2 AND config->>'protocol'=$3",
        [to, port, protocol],
      )
      if (taken.rowCount)
        problems.push(`Port ${port} is already in use on ${next.name}`)
    }
    const open = [
      ...ports.map((row) => row.port),
      ...(found.config?.runtime.ports.map((port) => port.host) ?? []),
    ]
    if (open.length)
      changes.push(
        `Port ${open.join(', ')} opens on ${next.name} instead. Whoever connects to it directly needs the address of ${next.name}.`,
      )
    await check(async () => {
      guest = await reserve(db, item.project, item.service, {
        memory_mb: found.config?.runtime.memoryMb,
        cpus: found.config?.runtime.cpus,
      })
    })
  }
  // The private network of a project ends at its server.
  const others = (
    await db.query(
      `SELECT name FROM database_resources WHERE project=$1 AND connector_id=$2 AND id IS DISTINCT FROM $3
       ${item.kind === 'database' ? 'UNION SELECT s.name FROM services s JOIN LATERAL (SELECT connector_id FROM service_revisions WHERE project=s.project_slug AND service=s.slug ORDER BY revision_number DESC LIMIT 1) v ON true WHERE s.project_slug=$1 AND v.connector_id=$2' : ''} ORDER BY 1`,
      [
        item.project,
        found.connector,
        item.kind === 'database' ? item.id : null,
      ],
    )
  ).rows.map((row) => row.name as string)
  if (others.length)
    changes.push(
      `It loses its private connection to ${others.join(', ')} until you move ${others.length > 1 ? 'those' : 'that'} as well.`,
    )
  const kept = (
    await db.query(
      `SELECT id,kept FROM server_moves WHERE ${itemIs} AND state='done' AND from_connector=$4 AND jsonb_array_length(kept->'containers')+jsonb_array_length(kept->'volumes')>0`,
      [...keys(item), to],
    )
  ).rows as { id: string; kept: Copy }[]
  if (kept.length)
    changes.push(
      `The old copy on ${next.name} is replaced with the data of now.`,
    )
  return {
    found,
    guest: guest as Guest | null,
    problems,
    changes,
    replace: {
      containers: kept.flatMap((row) => row.kept.containers),
      volumes: kept.flatMap((row) => row.kept.volumes),
    },
    old: old.name as string,
    next: next.name as string,
  }
}

const sum = (shipment: Shipment) =>
  shipment.volumes.reduce((total, item) => total + (item.size ?? 0), 0)
class Tried extends Error {
  constructor(readonly result: Awaited<ReturnType<typeof plan>>) {
    super('Only tried')
  }
}
async function begin(user: User, item: Item, wanted: z.infer<typeof body>) {
  const result = await permissionTransaction(user, async (db, actor) => {
    throw new Tried(await plan(db, actor, item, wanted.to))
  }).catch((error) => {
    if (error instanceof Tried) return error.result
    throw error
  })
  const { found, replace } = result
  let shipment: Shipment | undefined
  if (!result.problems.length)
    try {
      shipment = (await ask(
        found.connector,
        { action: 'ship-inspect', ...found.names },
        60000,
      )) as Shipment
      result.problems.push(...shipment.problems)
      if (!shipment.containers.length)
        result.problems.push(
          'Nothing of it is on the server yet. Deploy it there by choosing the server in its settings.',
        )
      else
        result.problems.push(
          ...(
            await ask(
              wanted.to,
              { action: 'ship-check', shipment, replace },
              60000,
            )
          ).problems,
        )
    } catch (error) {
      if (!(error instanceof HTTPException)) throw error
      result.problems.push(error.message)
    }
  const size = shipment ? sum(shipment) : 0
  const pause = pauses(item, shipment)
  const answer = {
    problems: [...new Set(result.problems)],
    changes: result.changes,
    pause,
    size,
    from: result.old,
    to: result.next,
  }
  if (!wanted.confirm) return { started: false as const, ...answer }
  if (answer.problems.length)
    throw new HTTPException(409, { message: answer.problems.join('. ') })
  const id = randomUUID()
  await permissionTransaction(user, async (db, actor) => {
    await demandManaged(db, actor, item)
    // One at a time, and nothing is deployed meanwhile.
    await read(db, item)
    if (
      (await db.query(`SELECT 1 FROM app_moves WHERE ${itemIs}`, keys(item)))
        .rowCount
    )
      throw new HTTPException(409, { message: 'It is being moved already' })
    await db.query(
      'INSERT INTO server_moves(id,project,service,resource,from_connector,to_connector,actor,total) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [id, ...keys(item), found.connector, wanted.to, actor.id, size],
    )
    await db.query(
      "INSERT INTO app_moves(id,project,service,resource,connector_id,operation,server_move) VALUES($1,$2,$3,$4,$5,'{}',$1)",
      [id, ...keys(item), found.connector],
    )
  })
  active.add(id)
  void run(id, item, found, shipment!, replace, result.guest).finally(() =>
    active.delete(id),
  )
  return { started: true as const, id }
}
/** Storage has to stand still for the last copy. Other apps can overlap. */
function pauses(item: Item, shipment?: Shipment) {
  if (item.kind === 'database' || shipment?.volumes.length) return 'storage'
  return 'none'
}

const active = new Set<string>()
const load = async (id: string) =>
  (await pool.query('SELECT * FROM server_moves WHERE id=$1', [id])).rows[0] as
    Row | undefined
const set = (id: string, values: Record<string, unknown>) => {
  const names = Object.keys(values)
  return pool.query(
    `UPDATE server_moves SET ${names.map((name, n) => `${name}=$${n + 2}`).join(',')} WHERE id=$1`,
    [
      id,
      ...Object.values(values).map((value) =>
        value && typeof value === 'object' && !(value instanceof Date)
          ? JSON.stringify(value)
          : value,
      ),
    ],
  )
}

async function copy(
  move: { id: string; from: string; to: string; bytes: number },
  payload: ShipPayload,
  last: boolean,
) {
  const transfer = randomUUID()
  openRelay(transfer, move.from, move.to)
  try {
    await ask(move.to, { action: 'ship-receive', transfer, payload, last })
    await ask(move.from, { action: 'ship-send', transfer, payload, last })
    for (let lost = 0; ;) {
      await delay(1000)
      await set(move.id, { bytes: move.bytes + relayed(transfer) })
      let states
      try {
        states = await Promise.all(
          [move.from, move.to].map((host) =>
            ask(host, { action: 'ship-status', transfer }, 20000),
          ),
        )
        lost = 0
      } catch (error) {
        // A short interruption. The servers go on by themselves.
        if (++lost > 30) throw error
        await delay(1000)
        continue
      }
      const failed = states.find((item) => item.state === 'failed')
      if (failed)
        throw new HTTPException(502, {
          message: failed.error ?? 'The copy failed',
        })
      if (states.every((item) => item.state === 'done')) break
    }
    move.bytes += relayed(transfer)
  } finally {
    closeRelay(transfer)
  }
}

async function run(
  id: string,
  item: Item,
  found: Found,
  shipment: Shipment,
  replace: Copy,
  guest: Guest | null,
) {
  const { from_connector: from, to_connector: to } = (await load(id))!
  const move = { id, from, to, bytes: 0 }
  const running = shipment.containers.filter((entry) => entry.running)
  const volumes = shipment.volumes.map((volume) => volume.name)
  const overlap =
    pauses(item, shipment) === 'none' &&
    !!(await routesTo(pool, item, from)).length
  try {
    if (replace.containers.length || replace.volumes.length) {
      await ask(to, { action: 'ship-remove', ...replace })
      await pool.query(
        `UPDATE server_moves SET kept='{"containers":[],"volumes":[]}' WHERE ${itemIs} AND from_connector=$4 AND state='done'`,
        [...keys(item), to],
      )
    }
    await set(id, { step: 'image' })
    const none = { containers: [], volumes: [] }
    const { missing, problems } = await ask(to, {
      action: 'ship-check',
      shipment,
      replace: none,
    })
    // Nothing that was there before may be taken for a part of this move.
    if (problems.length)
      throw new HTTPException(409, { message: problems.join('. ') })
    for (const image of missing as string[]) await copy(move, { image }, true)
    // Only what this made is ever removed again.
    await set(id, { step: 'copy', made: { containers: [], volumes } })
    const { containers } = (await ask(to, {
      action: 'ship-create',
      shipment,
      guest,
      network: item.project,
    })) as { containers: string[] }
    await set(id, { made: { containers, volumes } })
    const next = (entry: Shipment['containers'][number]) =>
      containers[shipment.containers.indexOf(entry)]!
    if (running.length)
      for (const volume of volumes) await copy(move, { volume }, false)
    if (!overlap) {
      const stopped = running.map((entry) => entry.id)
      await set(id, { step: 'pause', stopped })
      await ask(from, {
        action: 'ship-stop',
        containers: [...stopped].reverse(),
      })
      for (const volume of volumes) await copy(move, { volume }, true)
    }
    await set(id, { step: 'start' })
    const started = running.map(next)
    await ask(to, { action: 'ship-start', containers: started })
    const end = Date.now() + 180000
    for (;;) {
      const state = (await ask(to, {
        action: 'ship-health',
        containers: started,
      })) as { ready: boolean; problem?: string }
      if (state.problem)
        throw new HTTPException(409, { message: state.problem })
      if (state.ready) break
      if (Date.now() > end)
        throw new HTTPException(409, {
          message: 'It was not ready on the new server after three minutes',
        })
      await delay(1000)
    }
    await set(id, { step: 'switch' })
    await prepareRoutes(item, from, to)
    await transaction((db) =>
      switchRecords(db, id, item, from, to, {
        containers: shipment.containers.map((entry) => entry.id),
        volumes,
      }),
    )
  } catch (error) {
    await giveUp(
      id,
      error instanceof HTTPException
        ? error.message
        : 'Something went wrong in Kloud',
    )
    if (!(error instanceof HTTPException))
      console.error('Move failed:', (error as Error).message)
    return
  }
  await settle(id)
}

/** Opens the way to the new server while visitors still use the old one. */
async function prepareRoutes(item: Item, from: string, to: string) {
  const routes = (await routesTo(pool, item, from)).filter(
    (route) => !route.cloudflare_tunnel && route.connector_id !== to,
  )
  if (!routes.length) return
  for (const route of routes)
    await transaction(async (db) => {
      const port = await reserveRoutePort(db, route.connector_id, to)
      await db.query(
        "INSERT INTO domain_paths(domain,kind,connector_id,mesh_port) VALUES($1,'prepare',$2,$3) ON CONFLICT(domain,kind) DO UPDATE SET connector_id=$2,mesh_port=$3",
        [route.id, to, port],
      )
    })
  const hosts = [...new Set([to, ...routes.map((route) => route.connector_id)])]
  for (let n = 0; ; n++) {
    await hurry(hosts)
    const ready = await Promise.all(
      hosts.map((host) => meshApplied(pool, host)),
    )
    if (ready.every(Boolean)) return
    if (n > 60)
      throw new HTTPException(409, {
        message:
          'The private network between the servers does not answer. Look at it under Private network.',
      })
    await delay(1000)
  }
}

/** Everything that says where it runs, in one step. */
async function switchRecords(
  db: PoolClient,
  id: string,
  item: Item,
  from: string,
  to: string,
  kept: Copy,
) {
  await db.query('SELECT pg_advisory_xact_lock(842196)')
  if (item.kind === 'database') {
    await db.query(
      'UPDATE database_resources SET connector_id=$2 WHERE id=$1',
      [item.id, to],
    )
    await db.query(
      'UPDATE database_public SET applied=NULL,error=NULL,generation=gen_random_uuid() WHERE resource=$1',
      [item.id],
    )
    await moveBackups(db, item, to)
  } else {
    const app = [item.project, item.service]
    const point = (config: PlatformConfig) => {
      config.connector_id = to
      if (config.source.type === 'github')
        config.source.config.connector_id = to
      return config
    }
    const revisions = (
      await db.query(
        'SELECT id,encrypted_config FROM service_revisions WHERE project=$1 AND service=$2 FOR UPDATE',
        app,
      )
    ).rows
    for (const row of revisions)
      await db.query(
        'UPDATE service_revisions SET encrypted_config=$2,connector_id=$3 WHERE id=$1',
        [row.id, seal(point(unseal(row.encrypted_config))), to],
      )
    await db.query(
      "UPDATE deployments SET connector_id=$3::uuid,config=CASE WHEN config ? 'connector_id' THEN jsonb_set(config,'{connector_id}',to_jsonb($3::text)) ELSE config END WHERE project=$1 AND application=$2",
      [...app, to],
    )
    await db.query(
      "UPDATE deployment_builds b SET config=jsonb_set(b.config,'{connector_id}',to_jsonb($3::text)) FROM deployments d WHERE d.id=b.deployment_id AND d.project=$1 AND d.application=$2 AND b.status='queued'",
      [...app, to],
    )
    await db.query(
      "UPDATE service_runs r SET connector_id=$3 FROM service_revisions v WHERE v.id=r.revision AND v.project=$1 AND v.service=$2 AND r.status='queued'",
      [...app, to],
    )
    await db.query(
      'UPDATE service_release_state SET connector_id=$3 WHERE project=$1 AND service=$2',
      [...app, to],
    )
    await db.query(
      'UPDATE service_listeners SET connector_id=$4,generation=gen_random_uuid(),applied=false,error=NULL,updated=now() WHERE project=$1 AND service=$2 AND connector_id=$3',
      [...app, from, to],
    )
    const routes = await routesTo(db, item, from)
    for (const route of routes) {
      if (route.cloudflare_tunnel) continue
      const path = (
        await db.query(
          "DELETE FROM domain_paths WHERE domain=$1 AND kind='prepare' RETURNING mesh_port",
          [route.id],
        )
      ).rows[0]
      // Visitors may already arrive where it runs now.
      const local = route.connector_id === to
      await db.query(
        'UPDATE service_domains SET target_connector=$2,mesh_port=$3 WHERE id=$1',
        [
          route.id,
          local ? null : to,
          local
            ? null
            : (path?.mesh_port ??
              (await reserveRoutePort(db, route.connector_id, to))),
        ],
      )
      // Visitors arrived here before, and arrive at the other server by now.
      // Both ways go on working, with the two in each other's place.
      const swapped =
        !local &&
        (
          await db.query(
            "UPDATE domain_paths p SET connector_id=d.connector_id,mesh_port=d.mesh_port FROM service_domains d WHERE d.id=p.domain AND p.domain=$1 AND p.kind='entry' AND p.connector_id=$2 RETURNING 1",
            [route.id, to],
          )
        ).rowCount
      if (swapped)
        await db.query(
          'UPDATE service_domains SET connector_id=$2,target_connector=NULL,mesh_port=NULL WHERE id=$1',
          [route.id, to],
        )
      // The old way stays open until everyone uses the new one.
      if (route.mesh_port !== null)
        await db.query(
          "INSERT INTO domain_paths(domain,kind,connector_id,mesh_port) VALUES($1,'prepare',$2,$3)",
          [route.id, from, route.mesh_port],
        )
    }
    await followToServer(
      db,
      routes
        .filter((route) => route.cloudflare_tunnel)
        .map((route) => route.id),
      to,
    )
  }
  await db.query(
    "UPDATE server_moves SET switched=true,step='settle',kept=$2 WHERE id=$1",
    [id, kept],
  )
}
/** Later backups go to the same storage, or to the disk of the new server. */
async function moveBackups(
  db: PoolClient,
  item: Extract<Item, { kind: 'database' }>,
  to: string,
) {
  const policies = (
    await db.query(
      'SELECT id,config FROM backup_policies WHERE resource=$1 FOR UPDATE',
      [item.id],
    )
  ).rows
  for (const policy of policies) {
    const destinations = []
    for (const entry of policy.config.destinations ?? []) {
      const old = (
        await db.query('SELECT * FROM backup_destinations WHERE id=$1', [
          entry.destination,
        ])
      ).rows[0]
      let destination: string
      if (!old || old.kind === 'disk')
        destination = await serverDestination(db, item.project, to)
      else {
        const same = (
          await db.query(
            'SELECT id FROM backup_destinations WHERE project=$1 AND connector_id=$2 AND name=$3 AND kind=$4',
            [old.project, to, old.name, old.kind],
          )
        ).rows[0]
        destination = same?.id ?? randomUUID()
        if (!same)
          await db.query(
            'INSERT INTO backup_destinations(id,project,connector_id,name,kind,encrypted_config) VALUES($1,$2,$3,$4,$5,$6)',
            [
              destination,
              old.project,
              to,
              old.name,
              old.kind,
              old.encrypted_config,
            ],
          )
        // The storage of another project, which only this database may use.
        if (old.project !== item.project)
          await db.query(
            'INSERT INTO backup_destination_databases(destination,resource) VALUES($1,$2) ON CONFLICT DO NOTHING',
            [destination, item.id],
          )
      }
      destinations.push({ ...entry, destination })
    }
    await db.query(
      "UPDATE backup_policies SET config=jsonb_set(config,'{destinations}',$2::jsonb) WHERE id=$1",
      [policy.id, JSON.stringify(destinations)],
    )
  }
}

/** After the switch: waits until visitors follow, then ends the old one. */
async function settle(id: string) {
  const row = await load(id)
  const item = row && (await itemOf(pool, row))
  if (!row || !item) return
  const { from_connector: from, to_connector: to } = row
  for (let n = 0; n < 60; n++) {
    await hurry([
      ...new Set([
        ...(await routesTo(pool, item, to)).map((route) => route.connector_id),
        to,
      ]),
    ])
    const routes = await routesTo(pool, item, to)
    const arrivals = [
      ...new Set(
        routes
          .filter((route) => !route.cloudflare_tunnel)
          .map((route) => route.connector_id),
      ),
    ]
    const ready = await Promise.all([
      ...arrivals.map(
        async (host) =>
          !!(
            await pool.query(
              'SELECT 1 FROM proxy_status WHERE connector_id=$1 AND applied=$2',
              [host, await routesHash(pool, host)],
            )
          ).rowCount,
      ),
      !routes.some((route) => route.cloudflare_tunnel) ||
        cloudflareApplied(pool, to),
    ])
    if (ready.every(Boolean)) break
    await delay(1000)
  }
  try {
    await closePaths(row)
    await ask(from, { action: 'ship-stop', containers: row.kept.containers })
  } catch (error) {
    // It tries again every minute, because two of them must not go on for long.
    await set(id, { error: (error as Error).message.slice(0, 500) })
    return
  }
  await pool.query('DELETE FROM app_moves WHERE server_move=$1', [id])
  await set(id, {
    state: 'done',
    step: 'done',
    error: null,
    finished: new Date(),
  })
}
const closePaths = (row: Row) =>
  pool.query(
    "DELETE FROM domain_paths p USING service_domains d WHERE d.id=p.domain AND p.kind='prepare' AND d.project=$1 AND d.service=$2",
    [row.project, row.service],
  )
/** Before the switch: removes the new one and starts the old one again. */
async function giveUp(id: string, reason: string) {
  const row = await load(id)
  if (!row || row.switched) return
  await set(id, { error: reason.slice(0, 1000), step: 'undo' })
  await closePaths(row)
  try {
    // The old one first, because that is what people wait for.
    if (row.stopped.length)
      await ask(row.from_connector, {
        action: 'ship-start',
        containers: row.stopped,
      })
    await set(id, { stopped: [] })
    if (row.made.containers.length || row.made.volumes.length)
      await ask(row.to_connector, { action: 'ship-remove', ...row.made })
  } catch (error) {
    console.error('A move is not undone yet:', (error as Error).message)
    return
  }
  await pool.query('DELETE FROM app_moves WHERE server_move=$1', [id])
  await set(id, { state: 'failed', finished: new Date() })
}
/** Goes on with moves that were interrupted, such as by an update of Kloud. */
export async function resumeServerMoves() {
  const rows = (
    await pool.query("SELECT * FROM server_moves WHERE state='running'")
  ).rows as (Row & { error: string | null })[]
  for (const row of rows) {
    if (active.has(row.id)) continue
    active.add(row.id)
    await (
      row.switched
        ? settle(row.id)
        : giveUp(row.id, row.error ?? 'Kloud started again during the move')
    ).finally(() => active.delete(row.id))
  }
}

/**
 * Lets visitors arrive at the server that runs the app. The old one still sends
 * them on, so nobody notices how long a change in DNS takes.
 */
async function arrive(
  user: User,
  project: string,
  service: string,
  id: string,
) {
  const look = async (db: Database) => {
    const route = (
      await db.query(
        "SELECT connector_id,target_connector,mesh_port,cloudflare_tunnel,config->>'hostname' AS hostname,(config->>'https')::boolean AS https FROM service_domains WHERE id=$1 AND project=$2 AND service=$3",
        [id, project, service],
      )
    ).rows[0]
    if (!route) throw new HTTPException(404, { message: 'Domain not found' })
    if (!route.target_connector || route.cloudflare_tunnel)
      throw new HTTPException(409, {
        message: 'Visitors already arrive where the app runs',
      })
    await demandServerAllowed(db, project, route.target_connector)
    await demandWildcardServer(db, route.hostname, route.target_connector)
    await demandGateKept(db, route.hostname, route.target_connector)
    const unfinished = await db.query(
      "SELECT 1 FROM domain_paths p JOIN service_domains d ON d.id=p.domain WHERE d.config->>'hostname'=$1 AND p.kind='entry'",
      [route.hostname],
    )
    if (unfinished.rowCount)
      throw new HTTPException(409, {
        message:
          'Finish the last change of this domain first, by saying that its DNS has changed',
      })
    const others = await db.query(
      "SELECT 1 FROM service_domains WHERE config->>'hostname'=$1 AND target_connector IS DISTINCT FROM $2",
      [route.hostname, route.target_connector],
    )
    if (others.rowCount)
      throw new HTTPException(409, {
        message:
          'Another path of this domain leads to an app on a different server. Move that app first.',
      })
    const host = (
      await db.query(
        'SELECT name,capabilities FROM connectors WHERE id=$1 AND NOT revoked',
        [route.target_connector],
      )
    ).rows[0]
    if (!host?.capabilities.includes('proxy'))
      throw new HTTPException(409, {
        message: `${host?.name ?? 'That server'} is not set up to receive visitors`,
      })
    return route as {
      connector_id: string
      target_connector: string
      hostname: string
      https: boolean
    }
  }
  const route = await permissionTransaction(user, async (db, actor) => {
    await demandManaged(db, actor, { kind: 'app', project, service })
    return look(db)
  })
  if (route.https) {
    const { files } = await ask(route.connector_id, {
      action: 'ship-certificate',
      hostname: route.hostname,
    })
    if (files)
      await ask(route.target_connector, {
        action: 'ship-certificate',
        hostname: route.hostname,
        files,
      })
  }
  await permissionTransaction(user, async (db, actor) => {
    await demandManaged(db, actor, { kind: 'app', project, service })
    await db.query('SELECT pg_advisory_xact_lock(842196)')
    const now = await look(db)
    if (now.target_connector !== route.target_connector)
      throw new HTTPException(409, { message: 'Try again' })
    const rows = (
      await db.query(
        "SELECT id,connector_id,target_connector,mesh_port FROM service_domains WHERE config->>'hostname'=$1 FOR UPDATE",
        [route.hostname],
      )
    ).rows
    for (const row of rows) {
      await db.query(
        'UPDATE service_domains SET connector_id=$2,target_connector=NULL,mesh_port=NULL WHERE id=$1',
        [row.id, row.target_connector],
      )
      await db.query(
        "INSERT INTO domain_paths(domain,kind,connector_id,mesh_port) VALUES($1,'entry',$2,$3) ON CONFLICT(domain,kind) DO UPDATE SET connector_id=$2,mesh_port=$3",
        [row.id, row.connector_id, row.mesh_port],
      )
    }
  })
}

/** Uses the old copy again, with its data from the moment of the move. */
async function goBack(user: User, item: Item) {
  const row = await permissionTransaction(user, async (db, actor) => {
    await demandManaged(db, actor, item)
    const found = await read(db, item)
    const row = (
      await db.query(
        `SELECT * FROM server_moves WHERE ${itemIs} AND state='done' AND to_connector=$4 AND jsonb_array_length(kept->'containers')>0 ORDER BY created DESC LIMIT 1 FOR UPDATE`,
        [...keys(item), found.connector],
      )
    ).rows[0] as Row | undefined
    if (!row)
      throw new HTTPException(404, { message: 'There is no old copy any more' })
    if (
      (await db.query(`SELECT 1 FROM app_moves WHERE ${itemIs}`, keys(item)))
        .rowCount
    )
      throw new HTTPException(409, { message: 'It is being moved already' })
    return { ...row, names: found.names }
  })
  const { from_connector: old, to_connector: current } = row
  // The server may be gone, which is a good reason to go back.
  let left: Copy = { containers: [], volumes: [] }
  try {
    const shipment = (await ask(
      current,
      { action: 'ship-inspect', ...row.names },
      60000,
    )) as Shipment
    left = {
      containers: shipment.containers.map((entry) => entry.id),
      volumes: shipment.volumes.map((volume) => volume.name),
    }
    await ask(current, { action: 'ship-stop', containers: left.containers })
  } catch (error) {
    if (!(error instanceof HTTPException && error.status === 503)) throw error
  }
  try {
    await ask(old, { action: 'ship-start', containers: row.kept.containers })
    await transaction(async (db) => {
      await switchRecords(db, row.id, item, current, old, left)
      await db.query(
        "UPDATE server_moves SET from_connector=$2,to_connector=$3,step='done',finished=now() WHERE id=$1",
        [row.id, current, old],
      )
    })
    await hurry([old, current])
    await closePaths(row).catch(() => {})
  } catch (error) {
    await ask(old, {
      action: 'ship-stop',
      containers: row.kept.containers,
    }).catch(() => {})
    await ask(current, {
      action: 'ship-start',
      containers: left.containers,
    }).catch(() => {})
    throw error
  }
}

export const serverMoves = new Hono<Env>()
const arrival = '/projects/:project/services/:service/domains/:id/arrival'
serverMoves.use(arrival, requireUser)
serverMoves.post(arrival, async (c) => {
  const { project, service, id } = c.req.param()
  await arrive(c.get('user'), project, service, uuid.parse(id))
  return c.json({ ok: true })
})
/** DNS leads to the new server now, so the old one stops sending visitors on. */
serverMoves.delete(arrival, async (c) => {
  const { project, service, id } = c.req.param()
  await permissionTransaction(c.get('user'), async (db, actor) => {
    await demandManaged(db, actor, { kind: 'app', project, service })
    await db.query(
      `DELETE FROM domain_paths WHERE kind='entry' AND domain IN (SELECT id FROM service_domains WHERE config->>'hostname'=
        (SELECT config->>'hostname' FROM service_domains WHERE id=$1 AND project=$2 AND service=$3))`,
      [uuid.parse(id), project, service],
    )
  })
  return c.json({ ok: true })
})
for (const kind of ['app', 'database'] as const) {
  const path =
    kind === 'app'
      ? '/projects/:project/services/:name/server-move'
      : '/projects/:project/databases/:name/server-move'
  const itemFrom = (project: string, name: string): Item =>
    kind === 'app'
      ? { kind, project, service: name }
      : { kind, project, id: uuid.parse(name) }
  serverMoves.use(path, requireUser)
  serverMoves.use(`${path}/*`, requireUser)
  serverMoves.get(path, async (c) => {
    const item = itemFrom(c.req.param('project')!, c.req.param('name')!)
    await demandManaged(pool, c.get('user'), item)
    const rows = (
      await pool.query(
        `SELECT m.id,m.state,m.step,m.bytes::float8 AS bytes,m.total::float8 AS total,m.error,m.switched,m.created,m.finished,
          a.name AS from_name,b.name AS to_name,m.from_connector,m.to_connector,
          jsonb_array_length(m.kept->'containers')+jsonb_array_length(m.kept->'volumes')>0 AS kept
         FROM server_moves m JOIN connectors a ON a.id=m.from_connector JOIN connectors b ON b.id=m.to_connector
         WHERE (m.project=$1 AND m.service=$2 OR m.resource=$3) ORDER BY m.created DESC LIMIT 20`,
        keys(item),
      )
    ).rows
    const { connector } = await transaction((db) => read(db, item)).catch(
      (error) => {
        // An app that was never deployed has nowhere to go yet.
        if (error instanceof HTTPException && error.status === 409)
          return { connector: null }
        throw error
      },
    )
    const servers = []
    if (connector)
      for (const host of (
        await pool.query(
          'SELECT id,name FROM connectors WHERE NOT revoked AND id<>$1 ORDER BY name',
          [connector],
        )
      ).rows as { id: string; name: string }[])
        try {
          await demandServerAllowed(pool, item.project, host.id)
          servers.push(host)
        } catch (error) {
          if (!(error instanceof HTTPException)) throw error
        }
    const copies = rows.filter((row) => row.state === 'done' && row.kept)
    return c.json({
      current: rows[0] ?? null,
      copies,
      back: copies.find((row) => row.to_connector === connector)?.id ?? null,
      servers,
    })
  })
  serverMoves.post(path, async (c) =>
    c.json(
      await begin(
        c.get('user'),
        itemFrom(c.req.param('project')!, c.req.param('name')!),
        body.parse(await c.req.json()),
      ),
    ),
  )
  serverMoves.post(`${path}/back`, async (c) => {
    await goBack(
      c.get('user'),
      itemFrom(c.req.param('project')!, c.req.param('name')!),
    )
    return c.json({ ok: true })
  })
  serverMoves.delete(`${path}/copies/:move`, async (c) => {
    const item = itemFrom(c.req.param('project')!, c.req.param('name')!)
    await demandManaged(pool, c.get('user'), item)
    const row = (
      await pool.query(
        `SELECT * FROM server_moves WHERE ${itemIs} AND id=$4 AND state='done'`,
        [...keys(item), uuid.parse(c.req.param('move'))],
      )
    ).rows[0] as Row | undefined
    if (!row) throw new HTTPException(404, { message: 'Copy not found' })
    await ask(row.from_connector, { action: 'ship-remove', ...row.kept })
    await set(row.id, { kept: { containers: [], volumes: [] } })
    return c.json({ ok: true })
  })
}
