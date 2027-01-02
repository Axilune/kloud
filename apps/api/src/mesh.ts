import { gateColumn } from './gates.js'
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  type KeyObject,
} from 'node:crypto'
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
  meshSharedTargetSchema,
  meshDeviceNumbers,
  meshPort,
  meshSubnet,
  type MeshKem,
  type MeshPeer,
  type MeshServe,
  type MeshState,
  type MeshSharedTarget,
} from '@kloud/protocol/mesh'
import { requireUser, type Env } from './auth.js'
import { pool } from './db.js'
import { canBrowseResources } from './connector-workspace.js'
import { inventoryQuery } from './dashboard.js'
import { tunnelPorts } from './tunnels.js'
import { cloudflareError, cloudflareOpen } from './cloudflare-provider.js'
import { currentOrganization } from './organization-context.js'
import {
  demandServer,
  hasServer,
  permissionTransaction,
} from './permissions.js'
import { seal, unseal } from './platform-secrets.js'
import { digest, setPrivateOrigins } from './security.js'
import { startedAs } from './runtime-names.js'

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

export async function migrateMeshDevices(db: Database) {
  if (
    (await db.query('SELECT version FROM migrations WHERE version=39')).rowCount
  )
    return
  await db.query(`
    CREATE TABLE mesh_devices (
      id uuid PRIMARY KEY, name text NOT NULL, number integer NOT NULL UNIQUE,
      public_key text NOT NULL UNIQUE,
      entry_connector uuid NOT NULL REFERENCES mesh_nodes ON DELETE CASCADE,
      created timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO migrations(version) VALUES(39);
  `)
}

/**
 * Whether visitors can reach a server has nothing to do with who opens the
 * private connection: a VPS may only dial out, and still have its own domains.
 */
export async function migrateMeshVisitors(db: Database) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=67')).rowCount)
    return
  await db.query(
    'ALTER TABLE mesh_nodes ADD COLUMN visitors boolean NOT NULL DEFAULT false',
  )
  await db.query('INSERT INTO migrations(version) VALUES(67)')
}

/** A laptop or phone. It always connects through one server with an address. */
export interface MeshDevice {
  number: number
  public_key: string
  entry_connector: string
  preshared_key?: string
}
export interface MeshNode {
  id: string
  number: number
  endpoint: string | null
  public_key: string
  online: boolean
  kem?: MeshKem | null
}
const fingerprint = (value: string) =>
  createHash('sha256').update(value).digest('hex')
/** What `me` needs to agree on a preshared key with `other`. */
function kemOf(me: MeshNode, other: MeshNode): Pick<MeshPeer, 'kem'> {
  if (!me.kem || !other.kem) return {}
  const wrapped = other.kem.wrapped[me.public_key]
  const accepted = other.kem.accepted[me.public_key]
  return {
    kem: {
      public_key: other.kem.public_key,
      // Without this, a server that was reinstalled could not open it.
      ...(wrapped?.for === fingerprint(me.kem.public_key)
        ? { ciphertext: wrapped.ciphertext }
        : {}),
      ...(accepted ? { accepted } : {}),
    },
  }
}
/** Both sides use the same preshared key. */
export function quantumSafe(a: MeshNode, b: MeshNode) {
  const agreed = (from: MeshNode, to: MeshNode) => {
    const wrapped = from.kem?.wrapped[to.public_key]
    return (
      !!wrapped &&
      to.kem?.accepted[from.public_key] === fingerprint(wrapped.ciphertext)
    )
  }
  return agreed(a, b) || agreed(b, a)
}
/**
 * Two servers talk directly when either has a public address. Otherwise their
 * traffic passes through one that has, which every server must agree on.
 */
export function meshPeers(
  nodes: MeshNode[],
  id: string,
  devices: MeshDevice[] = [],
): MeshPeer[] {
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
        // WireGuard says nothing until there is traffic. Dialing everyone who
        // has an address connects two servers that both have one, even when the
        // firewall of one of them is closed.
        keepalive: !!node.endpoint,
        ...kemOf(me, node),
      })
  if (relay)
    for (const node of ordered)
      if (node.id !== id && !peers.has(node.id))
        peers.get(relay.id)!.allowed_ips.push(meshAddress(node.number))
  for (const device of devices)
    if (device.entry_connector !== id)
      peers
        .get(device.entry_connector)
        ?.allowed_ips.push(meshAddress(device.number))
  return [
    ...peers.values(),
    ...devices
      .filter((device) => device.entry_connector === id)
      .map((device) => ({
        public_key: device.public_key,
        endpoint: null,
        allowed_ips: [meshAddress(device.number)],
        keepalive: false,
        ...(device.preshared_key
          ? { preshared_key: device.preshared_key }
          : {}),
      })),
  ]
}
/** Where a server finds the thing it forwards to. */
export const targetLocation = (target: MeshSharedTarget) =>
  target.kind === 'address'
    ? { host: target.host }
    : target.kind === 'container'
      ? { container: target.container }
      : target.kind === 'dashboard'
        ? { dashboard: true }
        : { gateway: true }

async function served(db: Database, connector: string): Promise<MeshServe[]> {
  const services = (
    await db.query(
      'SELECT id,port,target FROM mesh_services WHERE connector_id=$1 ORDER BY id',
      [connector],
    )
  ).rows as { id: string; port: number; target: MeshSharedTarget }[]
  const routes = (
    await db.query(
      `SELECT id,mesh_port,${startedAs},config,connector_id AS entry FROM service_domains d WHERE target_connector=$1
       UNION ALL SELECT CASE p.kind WHEN 'prepare' THEN d.id ELSE p.id END,p.mesh_port,${startedAs},d.config,CASE p.kind WHEN 'prepare' THEN d.connector_id ELSE p.connector_id END FROM domain_paths p JOIN service_domains d ON d.id=p.domain
        WHERE $1=CASE p.kind WHEN 'prepare' THEN p.connector_id ELSE COALESCE(d.target_connector,d.connector_id) END ORDER BY id`,
      [connector],
    )
  ).rows
  const numbers = new Map<string, number>(
    (await db.query('SELECT connector_id,number FROM mesh_nodes')).rows.map(
      (row) => [row.connector_id, row.number],
    ),
  )
  // Only the server where visitors arrive has to get here, and no other one.
  const from = (entry: string) => ({
    sources: [entry, connector]
      .filter((id) => numbers.has(id))
      .map((id) => `${meshAddress(numbers.get(id)!)}/32`),
  })
  const tunnels = (
    await db.query(
      'SELECT id,mesh_port,target,entry,entry_connector FROM tunnels WHERE connector_id=$1 AND cloudflare_tunnel IS NULL ORDER BY id',
      [connector],
    )
  ).rows
  return [
    ...services.map(({ id, port, target }) => ({
      key: id,
      port,
      local: true,
      ...targetLocation(target),
      target_port: target.port,
    })),
    ...tunnels.map((tunnel) => ({
      key: tunnel.id,
      port: tunnel.mesh_port,
      // Visitors may arrive at the same server that runs the service.
      local: tunnel.entry_connector === connector,
      protocol: tunnel.entry.protocol ?? 'tcp',
      ...from(tunnel.entry_connector),
      ...targetLocation(tunnel.target),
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
      ...from(route.entry),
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
  return nextRoutePort(db)
}
async function saveNode(
  db: Database,
  id: string,
  endpoint: string | null,
  visitors: boolean | null = null,
) {
  await db.query(
    `INSERT INTO mesh_nodes(connector_id,number,endpoint,visitors)
     SELECT $1,(SELECT min(p) FROM generate_series(1,$3::int) p WHERE NOT EXISTS (SELECT 1 FROM mesh_nodes WHERE number=p)),$2,COALESCE($4,false)
     ON CONFLICT(connector_id) DO UPDATE SET endpoint=$2,visitors=COALESCE($4,mesh_nodes.visitors)`,
    [id, endpoint, meshDeviceNumbers.min - 1, visitors],
  )
}
/**
 * Adds the server that runs something to the private network, which also
 * carries traffic within one server. It only dials out and opens no port.
 */
export async function joinMesh(db: Database, connector: string) {
  await db.query('SELECT pg_advisory_xact_lock(842196)')
  const able = await db.query(
    "SELECT 1 FROM connectors c WHERE id=$1 AND NOT revoked AND 'mesh-v1'=ANY(capabilities) AND NOT EXISTS (SELECT 1 FROM mesh_nodes WHERE connector_id=c.id)",
    [connector],
  )
  if (able.rowCount) await saveNode(db, connector, null)
}
/** The caller holds the lock above until the port is saved. */
export async function nextRoutePort(db: Database) {
  const port = (
    await db.query(
      'SELECT p FROM generate_series($1::int,$2::int) p WHERE NOT EXISTS (SELECT 1 FROM service_domains WHERE mesh_port=p) AND NOT EXISTS (SELECT 1 FROM tunnels WHERE mesh_port=p) AND NOT EXISTS (SELECT 1 FROM domain_paths WHERE mesh_port=p) ORDER BY p LIMIT 1',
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
        'cloudflare-v1'=ANY(c.capabilities) AS cloudflare,
        c.public_addresses->'ipv4'->>'address' AS suggested,'proxy'=ANY(c.capabilities) AS proxy,
        COALESCE(NULLIF(c.dns_targets->>'ipv4',''),c.public_addresses->'ipv4'->>'address') AS dns_address,
        n.number,n.endpoint,(n.endpoint IS NOT NULL OR n.visitors) IS TRUE AS visitors,n.public_key,n.status,CASE WHEN 'mesh-pq-v1'=ANY(c.capabilities) THEN n.kem END AS kem,
        (n.reported IS NOT NULL AND n.reported>now()-interval '30 seconds') AS reporting
       FROM connectors c LEFT JOIN mesh_nodes n ON n.connector_id=c.id
       WHERE NOT c.revoked ORDER BY c.name,c.id`,
    )
  ).rows
  const byKey = new Map(nodes.map((node) => [node.public_key, node]))
  const connections = (node: any) => {
    const others = node.reporting
      ? Object.entries(node.status.handshakes ?? {})
          .filter(([, at]) => Date.now() / 1000 - Number(at) < 200)
          .map(([key]) => byKey.get(key))
          .filter(Boolean)
      : []
    return {
      connected: others.map((other) => other.name),
      post_quantum:
        !!others.length && others.every((other) => quantumSafe(node, other)),
    }
  }
  return c.json({
    nodes: nodes.map((node) => ({
      id: node.id,
      name: node.name,
      host: node.host,
      supported: node.supported,
      cloudflare: node.cloudflare,
      online: node.online,
      suggested: node.suggested,
      enabled: node.number !== null,
      proxy: node.proxy,
      dns_address: node.dns_address,
      address: node.number === null ? null : meshAddress(node.number),
      endpoint: node.endpoint,
      visitors: node.visitors,
      error: node.number !== null && node.reporting ? node.status.error : null,
      reporting: node.reporting,
      // WireGuard renews a handshake every two minutes while traffic flows.
      ...connections(node),
    })),
    // Names for the picker, only for people who may browse containers anyway.
    containers: canBrowseResources(c.get('user'))
      ? (
          await pool.query(
            `SELECT i.connector_id,data->>'name' AS name,data->>'image' AS image FROM (${inventoryQuery}) i WHERE data->>'state'='running' ORDER BY 2`,
          )
        ).rows
      : [],
    tunnels: (
      await pool.query(
        `SELECT t.id,t.name,t.connector_id,t.entry_connector,t.target,t.entry,
          COALESCE(split_part(e.endpoint,':',1),CASE WHEN e.visitors THEN (SELECT public_addresses->'ipv4'->>'address' FROM connectors WHERE id=t.entry_connector) END) AS public_address,
          CASE WHEN t.cloudflare_tunnel IS NOT NULL THEN ${cloudflareError('t', 'f')} ELSE COALESCE(n.status->>'error',n.status->'services'->>(t.id::text),
            CASE WHEN t.entry->>'kind'='port' THEN NULLIF(e.status->'ports'->>(t.id::text),'') ELSE p.error END) END AS error,
          (t.cloudflare_tunnel IS NOT NULL OR (n.reported>now()-interval '30 seconds' AND e.reported>now()-interval '30 seconds')) IS TRUE AS reporting,
          CASE WHEN t.cloudflare_tunnel IS NOT NULL THEN ${cloudflareOpen('t', 'f')} WHEN t.entry->>'kind'='port' THEN e.status->'ports'->>(t.id::text)='' ELSE p.applied=p.desired END IS TRUE AS open,
          p.certificates->>(t.entry->>'hostname') AS certificate,p.certificate_details->(t.entry->>'hostname') AS certificate_details,
          (SELECT json_build_object('issuer',u.issuer,'expires',u.expires) FROM domain_certificates u WHERE u.hostname=t.entry->>'hostname') AS uploaded,${gateColumn("t.entry->>'hostname'")}
         FROM tunnels t LEFT JOIN mesh_nodes n ON n.connector_id=t.connector_id LEFT JOIN mesh_nodes e ON e.connector_id=t.entry_connector
         LEFT JOIN cloudflare_status f ON f.connector_id=t.connector_id
         LEFT JOIN proxy_status p ON p.connector_id=t.entry_connector ORDER BY t.name,t.id`,
      )
    ).rows,
    zones: hasServer(c.get('user'), 'dns.manage')
      ? (
          await pool.query(
            'SELECT z.id,z.name FROM dns_zones z JOIN dns_providers p ON p.id=z.provider_id WHERE p.owner_project IS NULL AND p.enabled ORDER BY z.name',
          )
        ).rows
      : [],
    devices: (
      await pool.query(
        `SELECT d.id,d.name,d.number,d.entry_connector,d.encrypted_psk IS NOT NULL AS post_quantum,
          (n.status->'handshakes'->>d.public_key)::bigint AS handshake
         FROM mesh_devices d JOIN mesh_nodes n ON n.connector_id=d.entry_connector ORDER BY d.name,d.id`,
      )
    ).rows.map(({ number, handshake, ...device }) => ({
      ...device,
      address: meshAddress(number),
      seen: handshake ? new Date(Number(handshake) * 1000).toISOString() : null,
    })),
    services: (
      await pool.query(
        `SELECT s.id,s.name,s.port,s.connector_id,s.target,n.number,n.status->'services'->>(s.id::text) AS error
         FROM mesh_services s JOIN mesh_nodes n USING(connector_id) ORDER BY s.name,s.id`,
      )
    ).rows.map(({ number, ...service }) => ({
      ...service,
      address: `${meshAddress(number)}:${service.port}`,
    })),
  })
})
mesh.put('/mesh/nodes/:connector', async (c) => {
  const body = z
    .object({
      endpoint: meshEndpointSchema.nullable(),
      visitors: z.boolean().optional(),
    })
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
    if (
      !body.endpoint &&
      (
        await db.query('SELECT 1 FROM mesh_devices WHERE entry_connector=$1', [
          id,
        ])
      ).rowCount
    )
      throw new HTTPException(409, {
        message:
          'Personal devices connect to this address. Remove those devices first.',
      })
    await saveNode(db, id, body.endpoint, body.visitors)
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
       UNION ALL SELECT 1 FROM service_domains WHERE target_connector IS NOT NULL AND (connector_id=$1 OR target_connector=$1)
       UNION ALL SELECT 1 FROM mesh_devices WHERE entry_connector=$1
       UNION ALL SELECT 1 FROM tunnels WHERE cloudflare_tunnel IS NULL AND (connector_id=$1 OR entry_connector=$1) LIMIT 1`,
      [id],
    )
    if (used.rowCount)
      throw new HTTPException(409, {
        message:
          'Remove the tunnels, shared services, devices and domains that use this server first',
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
      target: meshSharedTargetSchema,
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
  await refreshPrivateOrigins()
  return c.json({ id }, 201)
})
/** Browsers may sign in at the address the dashboard has inside the network. */
async function refreshPrivateOrigins() {
  const rows = (
    await pool.query(
      "SELECT s.port,n.number FROM mesh_services s JOIN mesh_nodes n USING(connector_id) WHERE s.target->>'kind'='dashboard'",
    )
  ).rows
  setPrivateOrigins(
    currentOrganization()?.slug ?? 'default',
    rows.map((row) => `http://${meshAddress(row.number)}:${row.port}`),
  )
}
const rawKey = (key: KeyObject, type: 'spki' | 'pkcs8') =>
  key
    .export({ format: 'der', type: type as 'pkcs8' })
    .subarray(-32)
    .toString('base64')
mesh.post('/mesh/devices', async (c) => {
  const body = z
    .object({
      name: z.string().trim().min(1).max(100),
      entry_connector: uuid,
    })
    .strict()
    .parse(await c.req.json())
  const id = randomUUID(),
    keys = generateKeyPairSync('x25519'),
    psk = randomBytes(32).toString('base64')
  const { number, entry } = await permissionTransaction(
    c.get('user'),
    async (db, actor) => {
      demandServer(actor, 'connectors.manage')
      await db.query('SELECT pg_advisory_xact_lock(842196)')
      const entry = (
        await db.query(
          "SELECT n.endpoint,n.public_key,'mesh-pq-v1'=ANY(c.capabilities) AS psk FROM mesh_nodes n JOIN connectors c ON c.id=n.connector_id WHERE n.connector_id=$1",
          [body.entry_connector],
        )
      ).rows[0]
      if (!entry?.endpoint || !entry.public_key)
        throw new HTTPException(409, {
          message:
            'Choose a server that is in the private network and has a public address',
        })
      const number = (
        await db.query(
          'SELECT p FROM generate_series($1::int,$2::int) p WHERE NOT EXISTS (SELECT 1 FROM mesh_devices WHERE number=p) ORDER BY p LIMIT 1',
          [meshDeviceNumbers.min, meshDeviceNumbers.max],
        )
      ).rows[0]?.p
      if (!number)
        throw new HTTPException(409, {
          message: 'No device addresses are left',
        })
      await db.query(
        'INSERT INTO mesh_devices(id,name,number,public_key,entry_connector,encrypted_psk) VALUES($1,$2,$3,$4,$5,$6)',
        [
          id,
          body.name,
          number,
          rawKey(keys.publicKey, 'spki'),
          body.entry_connector,
          // The server needs it too, so unlike the private key it is kept.
          entry.psk ? seal(psk) : null,
        ],
      )
      return { number: number as number, entry }
    },
  )
  // The private key is only in this answer. It is not stored anywhere.
  return c.json(
    {
      id,
      config: [
        '[Interface]',
        `PrivateKey = ${rawKey(keys.privateKey, 'pkcs8')}`,
        `Address = ${meshAddress(number)}/32`,
        'MTU = 1420',
        '',
        '[Peer]',
        `PublicKey = ${entry.public_key}`,
        ...(entry.psk ? [`PresharedKey = ${psk}`] : []),
        `Endpoint = ${entry.endpoint.includes(':') ? entry.endpoint : `${entry.endpoint}:${meshPort}`}`,
        // Only the private network goes through the tunnel, not all traffic.
        `AllowedIPs = ${meshSubnet}`,
        'PersistentKeepalive = 25',
        '',
      ].join('\n'),
    },
    201,
  )
})
mesh.delete('/mesh/devices/:id', async (c) => {
  const id = uuid.parse(c.req.param('id'))
  await permissionTransaction(c.get('user'), async (db, actor) => {
    demandServer(actor, 'connectors.manage')
    await db.query('DELETE FROM mesh_devices WHERE id=$1', [id])
  })
  return c.json({ removed: true })
})
mesh.delete('/mesh/services/:id', async (c) => {
  const id = uuid.parse(c.req.param('id'))
  await permissionTransaction(c.get('user'), async (db, actor) => {
    demandServer(actor, 'connectors.manage')
    await db.query('DELETE FROM mesh_services WHERE id=$1', [id])
  })
  await refreshPrivateOrigins()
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
  const { public_key, kem, ...status } = meshReportSchema.parse(
    await c.req.json(),
  )
  // Only the public half of a server's key ever reaches this API.
  await pool.query(
    // The first report after a restart has no `kem`; the others keep using it.
    'UPDATE mesh_nodes SET public_key=$2,status=$3,reported=now(),kem=CASE WHEN public_key IS DISTINCT FROM $2 THEN $4::jsonb ELSE COALESCE($4::jsonb,kem) END WHERE connector_id=$1',
    [connector, public_key, status, kem ?? null],
  )
  const nodes = (
    await pool.query(
      `SELECT n.connector_id AS id,n.number,n.endpoint,n.public_key,CASE WHEN 'mesh-pq-v1'=ANY(c.capabilities) THEN n.kem END AS kem,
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
        WHERE d.connector_id=$1 AND d.mesh_port IS NOT NULL
       UNION ALL SELECT p.mesh_port,n.number,'tcp' FROM domain_paths p JOIN service_domains d ON d.id=p.domain
        JOIN mesh_nodes n ON n.connector_id=CASE p.kind WHEN 'prepare' THEN p.connector_id ELSE COALESCE(d.target_connector,d.connector_id) END
        WHERE $1=CASE p.kind WHEN 'prepare' THEN d.connector_id ELSE p.connector_id END ORDER BY 1`,
      [connector],
    )
  ).rows
  const serve = await served(pool, connector)
  const devices: MeshDevice[] = (
    await pool.query(
      'SELECT number,public_key,entry_connector,encrypted_psk FROM mesh_devices ORDER BY number',
    )
  ).rows.map(({ encrypted_psk, ...device }) => ({
    ...device,
    // Only for the server that the device connects to.
    ...(encrypted_psk && device.entry_connector === connector
      ? { preshared_key: unseal(encrypted_psk) as string }
      : {}),
  }))
  // Also restores the dashboard's private addresses after an API restart.
  await refreshPrivateOrigins()
  return c.json({
    node: {
      address: meshAddress(me.number),
      listen_port: me.endpoint ? Number(me.endpoint.split(':')[1]) : null,
    },
    desired: hash(serve),
    post_quantum: true,
    peers: meshPeers(nodes, connector, devices),
    listen: listen.map((row) => ({
      port: row.port,
      address: meshAddress(row.number),
      protocol: row.protocol,
    })),
    serve,
    publish: await tunnelPorts(pool, connector),
  } satisfies MeshState)
})
