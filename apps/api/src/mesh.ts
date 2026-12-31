import { createHash, randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import {
  meshAddress,
  meshEndpointSchema,
  meshReportSchema,
  meshRoutePorts,
  meshServicePorts,
  meshTargetSchema,
  type MeshPeer,
  type MeshServe,
  type MeshState,
  type MeshTarget,
} from '@kloud/protocol/mesh'
import { requireUser, type Env } from './auth.js'
import { pool } from './db.js'
import { canBrowseResources } from './connector-workspace.js'
import { inventoryQuery } from './dashboard.js'
import { tunnelPorts } from './tunnels.js'
import { demandServer, permissionTransaction } from './permissions.js'
import { digest } from './security.js'

type Database = Pick<PoolClient, 'query'>
const uuid = z.string().uuid()

export async function migrateMesh(db: Database) {
  if (
    (await db.query('SELECT version FROM migrations WHERE version=34')).rowCount
  )
    return
  await db.query(`
    CREATE TABLE mesh_nodes (
      connector_id uuid PRIMARY KEY REFERENCES connectors ON DELETE CASCADE,
      number integer NOT NULL UNIQUE CHECK (number BETWEEN 1 AND 65000),
      endpoint text, public_key text,
      status jsonb NOT NULL DEFAULT '{}', reported timestamptz
    );
    CREATE TABLE mesh_services (
      id uuid PRIMARY KEY, name text NOT NULL, port integer NOT NULL UNIQUE,
      connector_id uuid NOT NULL REFERENCES mesh_nodes ON DELETE CASCADE,
      target jsonb NOT NULL, created timestamptz NOT NULL DEFAULT now()
    );
    -- Set only when the container runs on another server than the proxy.
    ALTER TABLE service_domains ADD COLUMN target_connector uuid REFERENCES connectors ON DELETE CASCADE;
    ALTER TABLE service_domains ADD COLUMN mesh_port integer UNIQUE;
    INSERT INTO migrations(version) VALUES(34);
  `)
}

export interface MeshNode {
  id: string
  number: number
  endpoint: string | null
  public_key: string
  online: boolean
}
/**
 * Two servers talk directly when either has a public address. Otherwise their
 * traffic passes through one that has, which every server must agree on.
 */
export function meshPeers(nodes: MeshNode[], id: string): MeshPeer[] {
  const ordered = [...nodes].sort((a, b) => a.number - b.number)
  const me = ordered.find((node) => node.id === id)
  if (!me) return []
  const open = ordered.filter((node) => node.endpoint)
  const relay = open.find((node) => node.online) ?? open[0]
  const peers = new Map<string, MeshPeer>()
  for (const node of ordered)
    if (node.id !== id && (me.endpoint || node.endpoint))
      peers.set(node.id, {
        public_key: node.public_key,
        endpoint: node.endpoint,
        allowed_ips: [meshAddress(node.number)],
        keepalive: !me.endpoint,
      })
  if (relay)
    for (const node of ordered)
      if (node.id !== id && !peers.has(node.id))
        peers.get(relay.id)!.allowed_ips.push(meshAddress(node.number))
  return [...peers.values()]
}

async function served(db: Database, connector: string): Promise<MeshServe[]> {
  const services = (
    await db.query(
      'SELECT id,port,target FROM mesh_services WHERE connector_id=$1 ORDER BY id',
      [connector],
    )
  ).rows as { id: string; port: number; target: MeshTarget }[]
  const routes = (
    await db.query(
      'SELECT id,mesh_port,project,service,config FROM service_domains WHERE target_connector=$1 ORDER BY id',
      [connector],
    )
  ).rows
  const tunnels = (
    await db.query(
      'SELECT id,mesh_port,target,entry,entry_connector FROM tunnels WHERE connector_id=$1 ORDER BY id',
      [connector],
    )
  ).rows
  const where = (target: MeshTarget) =>
    target.kind === 'address'
      ? { host: target.host }
      : target.kind === 'container'
        ? { container: target.container }
        : { gateway: true }
  return [
    ...services.map(({ id, port, target }) => ({
      key: id,
      port,
      local: true,
      ...where(target),
      target_port: target.port,
    })),
    ...tunnels.map((tunnel) => ({
      key: tunnel.id,
      port: tunnel.mesh_port,
      // Visitors may arrive at the same server that runs the service.
      local: tunnel.entry_connector === connector,
      protocol: tunnel.entry.protocol ?? 'tcp',
      ...where(tunnel.target),
      target_port: tunnel.target.port,
    })),
    ...routes.map((route) => ({
      key: route.id,
      port: route.mesh_port,
      local: false,
      container: route.config.container,
      ...(route.config.network ? { network: route.config.network } : {}),
      project: route.project,
      service: route.service,
      target_port: route.config.port,
    })),
  ]
}
const hash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex')

/** Whether a server already forwards to the containers its routes now name. */
export async function meshApplied(db: Database, connector: string) {
  const row = (
    await db.query('SELECT status FROM mesh_nodes WHERE connector_id=$1', [
      connector,
    ])
  ).rows[0]
  const rules = await served(db, connector)
  // Only routes to deployed containers count here. Something else that is
  // switched off, such as a media server, must not hold up a release.
  return (
    !!row &&
    !row.status.error &&
    row.status.applied === hash(rules) &&
    !rules.some((rule) => rule.service && row.status.services?.[rule.key])
  )
}

/** Reserve a private port for a route whose container is on another server. */
export async function reserveRoutePort(
  db: Database,
  proxy: string,
  target: string,
) {
  await db.query('SELECT pg_advisory_xact_lock(842196)')
  const members = await db.query(
    "SELECT 1 FROM mesh_nodes n JOIN connectors c ON c.id=n.connector_id WHERE n.connector_id=ANY($1) AND NOT c.revoked AND 'mesh-v1'=ANY(c.capabilities)",
    [[proxy, target]],
  )
  if (members.rowCount !== new Set([proxy, target]).size)
    throw new HTTPException(409, {
      message:
        'Every server involved must be in the private network. A server administrator can add them under Administration / Private network.',
    })
  const port = (
    await db.query(
      'SELECT p FROM generate_series($1::int,$2::int) p WHERE NOT EXISTS (SELECT 1 FROM service_domains WHERE mesh_port=p) AND NOT EXISTS (SELECT 1 FROM tunnels WHERE mesh_port=p) ORDER BY p LIMIT 1',
      [meshRoutePorts.min, meshRoutePorts.max],
    )
  ).rows[0]?.p
  if (!port)
    throw new HTTPException(409, { message: 'No private route ports are left' })
  return port as number
}

export const mesh = new Hono<Env>()
mesh.use('/mesh', requireUser)
mesh.use('/mesh/*', requireUser)
mesh.get('/mesh', async (c) => {
  demandServer(c.get('user'), 'connectors.manage')
  const nodes = (
    await pool.query(
      `SELECT c.id,c.name,c.host,'mesh-v1'=ANY(c.capabilities) AS supported,
        (c.seen IS NOT NULL AND c.seen>now()-interval '20 seconds') AS online,
        c.public_addresses->'ipv4'->>'address' AS suggested,
        n.number,n.endpoint,n.public_key,n.status,
        (n.reported IS NOT NULL AND n.reported>now()-interval '30 seconds') AS reporting
       FROM connectors c LEFT JOIN mesh_nodes n ON n.connector_id=c.id
       WHERE NOT c.revoked ORDER BY c.name,c.id`,
    )
  ).rows
  const names = new Map(nodes.map((node) => [node.public_key, node.name]))
  return c.json({
    nodes: nodes.map((node) => ({
      id: node.id,
      name: node.name,
      host: node.host,
      supported: node.supported,
      online: node.online,
      suggested: node.suggested,
      enabled: node.number !== null,
      address: node.number === null ? null : meshAddress(node.number),
      endpoint: node.endpoint,
      error: node.number !== null && node.reporting ? node.status.error : null,
      reporting: node.reporting,
      // WireGuard renews a handshake every two minutes while traffic flows.
      connected: node.reporting
        ? Object.entries(node.status.handshakes ?? {})
            .filter(([, at]) => Date.now() / 1000 - Number(at) < 200)
            .map(([key]) => names.get(key))
            .filter(Boolean)
        : [],
    })),
    // Names for the picker, only for people who may browse containers anyway.
    containers: canBrowseResources(c.get('user'))
      ? (
          await pool.query(
            `SELECT i.connector_id,data->>'name' AS name,data->>'image' AS image FROM (${inventoryQuery}) i JOIN mesh_nodes n USING(connector_id) WHERE data->>'state'='running' ORDER BY 2`,
          )
        ).rows
      : [],
    tunnels: (
      await pool.query(
        `SELECT t.id,t.name,t.connector_id,t.entry_connector,t.target,t.entry,
          split_part(e.endpoint,':',1) AS public_address,
          COALESCE(n.status->>'error',n.status->'services'->>(t.id::text),
            CASE WHEN t.entry->>'kind'='port' THEN NULLIF(e.status->'ports'->>(t.id::text),'') ELSE p.error END) AS error,
          (n.reported>now()-interval '30 seconds' AND e.reported>now()-interval '30 seconds') IS TRUE AS reporting,
          CASE WHEN t.entry->>'kind'='port' THEN e.status->'ports'->>(t.id::text)='' ELSE p.applied=p.desired END IS TRUE AS open,
          p.certificates->>(t.entry->>'hostname') AS certificate
         FROM tunnels t JOIN mesh_nodes n ON n.connector_id=t.connector_id JOIN mesh_nodes e ON e.connector_id=t.entry_connector
         LEFT JOIN proxy_status p ON p.connector_id=t.entry_connector ORDER BY t.name,t.id`,
      )
    ).rows,
    services: (
      await pool.query(
        `SELECT s.id,s.name,s.port,s.connector_id,s.target,n.status->'services'->>(s.id::text) AS error
         FROM mesh_services s JOIN mesh_nodes n USING(connector_id) ORDER BY s.name,s.id`,
      )
    ).rows,
  })
})
mesh.put('/mesh/nodes/:connector', async (c) => {
  const body = z
    .object({ endpoint: meshEndpointSchema.nullable() })
    .strict()
    .parse(await c.req.json())
  const id = uuid.parse(c.req.param('connector'))
  await permissionTransaction(c.get('user'), async (db, actor) => {
    demandServer(actor, 'connectors.manage')
    await db.query('SELECT pg_advisory_xact_lock(842196)')
    const host = (
      await db.query(
        'SELECT capabilities FROM connectors WHERE id=$1 AND NOT revoked',
        [id],
      )
    ).rows[0]
    if (!host) throw new HTTPException(404, { message: 'Server not found' })
    if (!host.capabilities.includes('mesh-v1'))
      throw new HTTPException(409, {
        message: 'Update the connector on this server first',
      })
    await db.query(
      `INSERT INTO mesh_nodes(connector_id,number,endpoint)
       SELECT $1,(SELECT min(p) FROM generate_series(1,65000) p WHERE NOT EXISTS (SELECT 1 FROM mesh_nodes WHERE number=p)),$2
       ON CONFLICT(connector_id) DO UPDATE SET endpoint=$2`,
      [id, body.endpoint],
    )
  })
  return c.json({ saved: true })
})
mesh.delete('/mesh/nodes/:connector', async (c) => {
  const id = uuid.parse(c.req.param('connector'))
  await permissionTransaction(c.get('user'), async (db, actor) => {
    demandServer(actor, 'connectors.manage')
    await db.query('SELECT pg_advisory_xact_lock(842196)')
    const used = await db.query(
      `SELECT 1 FROM mesh_services WHERE connector_id=$1
       UNION ALL SELECT 1 FROM service_domains WHERE mesh_port IS NOT NULL AND (connector_id=$1 OR target_connector=$1)
       UNION ALL SELECT 1 FROM tunnels WHERE connector_id=$1 OR entry_connector=$1 LIMIT 1`,
      [id],
    )
    if (used.rowCount)
      throw new HTTPException(409, {
        message:
          'Remove the tunnels, shared services and domains that use this server first',
      })
    await db.query('DELETE FROM mesh_nodes WHERE connector_id=$1', [id])
  })
  return c.json({ removed: true })
})
mesh.post('/mesh/services', async (c) => {
  const body = z
    .object({
      name: z.string().trim().min(1).max(100),
      connector_id: uuid,
      port: z
        .number()
        .int()
        .min(meshServicePorts.min)
        .max(meshServicePorts.max),
      target: meshTargetSchema,
    })
    .strict()
    .parse(await c.req.json())
  const id = randomUUID()
  await permissionTransaction(c.get('user'), async (db, actor) => {
    demandServer(actor, 'connectors.manage')
    if (
      !(
        await db.query('SELECT 1 FROM mesh_nodes WHERE connector_id=$1', [
          body.connector_id,
        ])
      ).rowCount
    )
      throw new HTTPException(409, {
        message: 'Add this server to the private network first',
      })
    if (
      (await db.query('SELECT 1 FROM mesh_services WHERE port=$1', [body.port]))
        .rowCount
    )
      throw new HTTPException(409, {
        message: 'Another shared service already uses this port',
      })
    await db.query(
      'INSERT INTO mesh_services(id,name,port,connector_id,target) VALUES($1,$2,$3,$4,$5)',
      [id, body.name, body.port, body.connector_id, body.target],
    )
  })
  return c.json({ id }, 201)
})
mesh.delete('/mesh/services/:id', async (c) => {
  const id = uuid.parse(c.req.param('id'))
  await permissionTransaction(c.get('user'), async (db, actor) => {
    demandServer(actor, 'connectors.manage')
    await db.query('DELETE FROM mesh_services WHERE id=$1', [id])
  })
  return c.json({ removed: true })
})

export const meshWorker = new Hono()
meshWorker.post('/connectors/mesh/sync', async (c) => {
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
  const { public_key, ...status } = meshReportSchema.parse(await c.req.json())
  // Only the public half of a server's key ever reaches this API.
  await pool.query(
    'UPDATE mesh_nodes SET public_key=$2,status=$3,reported=now() WHERE connector_id=$1',
    [connector, public_key, status],
  )
  const nodes = (
    await pool.query(
      `SELECT n.connector_id AS id,n.number,n.endpoint,n.public_key,
        (n.reported IS NOT NULL AND n.reported>now()-interval '60 seconds') AS online
       FROM mesh_nodes n JOIN connectors c ON c.id=n.connector_id
       WHERE NOT c.revoked AND n.public_key IS NOT NULL ORDER BY n.number`,
    )
  ).rows as MeshNode[]
  const me = nodes.find((node) => node.id === connector)
  if (!me)
    return c.json({
      node: null,
      desired: '',
      peers: [],
      listen: [],
      serve: [],
      publish: [],
    } satisfies MeshState)
  const listen = (
    await pool.query(
      `SELECT s.port,n.number,'tcp' AS protocol FROM mesh_services s JOIN mesh_nodes n USING(connector_id) WHERE s.connector_id<>$1
       UNION ALL SELECT t.mesh_port,n.number,COALESCE(t.entry->>'protocol','tcp') FROM tunnels t JOIN mesh_nodes n USING(connector_id)
        WHERE t.entry_connector=$1 AND t.connector_id<>$1
       UNION ALL SELECT d.mesh_port,n.number,'tcp' FROM service_domains d JOIN mesh_nodes n ON n.connector_id=d.target_connector
        WHERE d.connector_id=$1 AND d.mesh_port IS NOT NULL ORDER BY 1`,
      [connector],
    )
  ).rows
  const serve = await served(pool, connector)
  return c.json({
    node: {
      address: meshAddress(me.number),
      listen_port: me.endpoint ? Number(me.endpoint.split(':')[1]) : null,
    },
    desired: hash(serve),
    peers: meshPeers(nodes, connector),
    listen: listen.map((row) => ({
      port: row.port,
      address: meshAddress(row.number),
      protocol: row.protocol,
    })),
    serve,
    publish: await tunnelPorts(pool, connector),
  } satisfies MeshState)
})
