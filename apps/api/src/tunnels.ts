/** Public domains and ports for services that Kloud did not deploy. */
import { gateBody } from '@kloud/protocol/gate'
import { removeGate, saveGate, withGates } from './gates.js'
import { demandWildcardServer } from './wildcards.js'
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import type { MeshPublish } from '@kloud/protocol/mesh'
import { tunnelSchema, type Tunnel } from '@kloud/protocol/tunnels'
import {
  certificateBody,
  removeCertificate,
  saveCertificate,
  sweepCertificates,
} from './certificates.js'
import { requireUser, type Env } from './auth.js'
import {
  publishThroughCloudflare,
  sweepCloudflare,
} from './cloudflare-tunnels.js'
import { pointAtServer } from './dns.js'
import { joinMesh, reserveRoutePort } from './mesh.js'
import { demandServer, permissionTransaction } from './permissions.js'
import { startedAs } from './runtime-names.js'

type Database = Pick<PoolClient, 'query'>

export async function migrateTunnels(db: Database) {
  if (
    (await db.query('SELECT version FROM migrations WHERE version=36')).rowCount
  )
    return
  await db.query(`
    CREATE TABLE tunnels (
      id uuid PRIMARY KEY, name text NOT NULL,
      connector_id uuid NOT NULL REFERENCES mesh_nodes ON DELETE CASCADE,
      entry_connector uuid NOT NULL REFERENCES mesh_nodes ON DELETE CASCADE,
      target jsonb NOT NULL, entry jsonb NOT NULL,
      mesh_port integer NOT NULL UNIQUE, created timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX tunnels_hostname ON tunnels((entry->>'hostname')) WHERE entry->>'kind'='domain';
    CREATE UNIQUE INDEX tunnels_port ON tunnels(entry_connector,(entry->>'protocol'),(entry->>'port')) WHERE entry->>'kind'='port';
    INSERT INTO migrations(version) VALUES(36);
  `)
}

export async function tunnelPorts(
  db: Database,
  connector: string,
): Promise<MeshPublish[]> {
  return (
    await db.query(
      "SELECT id,entry,mesh_port FROM tunnels WHERE entry_connector=$1 AND entry->>'kind'='port' ORDER BY id",
      [connector],
    )
  ).rows.map(({ id, entry, mesh_port }) => ({
    key: id,
    protocol: entry.protocol,
    port: entry.port,
    mesh_port,
    proxy_protocol: entry.proxy_protocol,
    sources: entry.sources,
  }))
}
/** Everything NGINX on a server routes, in the order it is hashed. */
export async function proxyRoutes(db: Database, connector: string) {
  const services = (
    await db.query(
      `SELECT project,service,config,mesh_port FROM (SELECT d.id,${startedAs},config,mesh_port FROM service_domains d WHERE connector_id=$1 AND cloudflare_tunnel IS NULL
       -- Visitors who still arrive here after their domain went elsewhere.
       UNION ALL SELECT p.id,${startedAs},d.config,p.mesh_port FROM domain_paths p JOIN service_domains d ON d.id=p.domain WHERE p.kind='entry' AND p.connector_id=$1) routes ORDER BY id`,
      [connector],
    )
  ).rows.map(({ mesh_port, ...route }) =>
    mesh_port === null ? route : { ...route, mesh_port },
  )
  const external = (
    await db.query(
      "SELECT id,entry,mesh_port FROM tunnels WHERE entry_connector=$1 AND entry->>'kind'='domain' ORDER BY id",
      [connector],
    )
  ).rows.map(({ id, entry, mesh_port }) => ({
    project: '',
    service: '',
    mesh_port,
    external: true,
    config: {
      hostname: entry.hostname,
      path: '/',
      port: mesh_port,
      container: id,
      https: entry.https,
      redirect: true,
    },
  }))
  return withGates(db, connector, [...services, ...external] as {
    project: string
    service: string
    config: any
    mesh_port?: number
    external?: boolean
  }[])
}

export const tunnels = new Hono<Env>()
tunnels.use('/tunnels', requireUser)
tunnels.use('/tunnels/*', requireUser)
tunnels.post('/tunnels', async (c) => {
  // Any device a server can reach may be named, so this is not a project role.
  demandServer(c.get('user'), 'connectors.manage')
  const body: Tunnel = tunnelSchema.parse(await c.req.json())
  if (body.entry.kind === 'cloudflare') {
    const { hostname, zone } = body.entry
    const id = await publishThroughCloudflare(
      c.get('user'),
      { project: null, connector: body.connector_id, zone, hostname },
      async (_, actor) => demandServer(actor, 'connectors.manage'),
      async (db, route) => {
        await db.query(
          'INSERT INTO tunnels(id,name,connector_id,entry_connector,target,entry,mesh_port,cloudflare_tunnel) VALUES($1,$2,$3,$3,$4,$5,$6,$7)',
          [
            route.id,
            body.name,
            body.connector_id,
            body.target,
            { kind: 'cloudflare', hostname },
            route.port,
            route.tunnel,
          ],
        )
      },
      'tunnels',
    )
    return c.json({ id }, 201)
  }
  const id = randomUUID()
  const { entry } = body
  await permissionTransaction(c.get('user'), async (db, actor) => {
    demandServer(actor, 'connectors.manage')
    await joinMesh(db, body.connector_id)
    // Also serializes with other domains, so a hostname has one owner.
    const port = await reserveRoutePort(
      db,
      body.entry_connector,
      body.connector_id,
    )
    if (entry.kind === 'domain') {
      await sweepCertificates(db)
      const proxy = await db.query(
        "SELECT 1 FROM connectors WHERE id=$1 AND 'proxy'=ANY(capabilities)",
        [body.entry_connector],
      )
      if (!proxy.rowCount)
        throw new HTTPException(409, {
          message: 'Managed NGINX is not enabled on the server visitors use',
        })
      const used = await db.query(
        `SELECT 1 FROM service_domains WHERE config->>'hostname'=$1
         UNION ALL SELECT 1 FROM tunnels WHERE entry->>'hostname'=$1 LIMIT 1`,
        [entry.hostname],
      )
      if (used.rowCount)
        throw new HTTPException(409, { message: 'This domain is already used' })
      await demandWildcardServer(db, entry.hostname, body.entry_connector)
    } else if (entry.kind === 'port') {
      const used = await db.query(
        `SELECT 1 FROM tunnels WHERE entry_connector=$1 AND entry->>'protocol'=$2 AND (entry->>'port')::int=$3
         UNION ALL SELECT 1 FROM service_listeners WHERE connector_id=$1 AND (config->>'enabled')::boolean AND config->>'protocol'=$2 AND (config->>'port')::int=$3
         LIMIT 1`,
        [body.entry_connector, entry.protocol, entry.port],
      )
      if (used.rowCount)
        throw new HTTPException(409, {
          message: 'This port is already used on that server',
        })
    }
    await db.query(
      'INSERT INTO tunnels(id,name,connector_id,entry_connector,target,entry,mesh_port) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [
        id,
        body.name,
        body.connector_id,
        body.entry_connector,
        body.target,
        body.entry,
        port,
      ],
    )
  })
  return c.json({ id }, 201)
})
tunnels.post('/tunnels/:id/dns', async (c) => {
  const { zone } = z
    .object({ zone: z.string().uuid() })
    .strict()
    .parse(await c.req.json())
  const id = z.string().uuid().parse(c.req.param('id'))
  return c.json(
    await permissionTransaction(c.get('user'), async (db, actor) => {
      demandServer(actor, 'connectors.manage')
      const row = (
        await db.query(
          `SELECT t.entry->>'hostname' AS hostname,c.name,COALESCE(NULLIF(c.dns_targets->>'ipv4',''),c.public_addresses->'ipv4'->>'address') AS address
           FROM tunnels t JOIN connectors c ON c.id=t.entry_connector WHERE t.id=$1 AND t.entry->>'kind'='domain'`,
          [id],
        )
      ).rows[0]
      if (!row) throw new HTTPException(404)
      if (!row.address)
        throw new HTTPException(409, {
          message: `Kloud does not know the public address of ${row.name}. Enter it on the page of that server.`,
        })
      return pointAtServer(db, actor, zone, row.hostname, row.address)
    }),
  )
})
tunnels.delete('/tunnels/:id', async (c) => {
  const id = z.string().uuid().parse(c.req.param('id'))
  await permissionTransaction(c.get('user'), async (db, actor) => {
    demandServer(actor, 'connectors.manage')
    await db.query('DELETE FROM tunnels WHERE id=$1', [id])
    await sweepCertificates(db)
  })
  await sweepCloudflare()
  return c.json({ removed: true })
})

async function domainTunnel(db: Database, id: string) {
  const row = (
    await db.query(
      "SELECT entry_connector,entry FROM tunnels WHERE id=$1 AND entry->>'kind'='domain' FOR UPDATE",
      [z.string().uuid().parse(id)],
    )
  ).rows[0]
  if (!row) throw new HTTPException(404)
  if (!row.entry.https)
    throw new HTTPException(409, {
      message: 'Turn on HTTPS for this domain first',
    })
  return row as { entry_connector: string; entry: { hostname: string } }
}
tunnels.put('/tunnels/:id/certificate', async (c) => {
  const body = certificateBody.parse(await c.req.json())
  return c.json(
    await permissionTransaction(c.get('user'), async (db, actor) => {
      demandServer(actor, 'connectors.manage')
      const row = await domainTunnel(db, c.req.param('id'))
      return saveCertificate(
        db,
        actor.id,
        row.entry_connector,
        row.entry.hostname,
        body,
      )
    }),
  )
})
tunnels.delete('/tunnels/:id/certificate', async (c) => {
  await permissionTransaction(c.get('user'), async (db, actor) => {
    demandServer(actor, 'connectors.manage')
    const row = await domainTunnel(db, c.req.param('id'))
    await removeCertificate(db, row.entry.hostname)
  })
  return c.json({ removed: true })
})
tunnels.put('/tunnels/:id/gate', async (c) => {
  const body = gateBody.parse(await c.req.json())
  await permissionTransaction(c.get('user'), async (db, actor) => {
    demandServer(actor, 'connectors.manage')
    const row = await domainTunnel(db, c.req.param('id'))
    await saveGate(db, actor.id, row.entry_connector, row.entry.hostname, body)
  })
  return c.json({ saved: true })
})
tunnels.delete('/tunnels/:id/gate', async (c) => {
  await permissionTransaction(c.get('user'), async (db, actor) => {
    demandServer(actor, 'connectors.manage')
    const row = await domainTunnel(db, c.req.param('id'))
    await removeGate(db, row.entry.hostname)
  })
  return c.json({ removed: true })
})
