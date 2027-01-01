/**
 * Public HTTPS addresses through Cloudflare Tunnels. The server only dials out
 * to Cloudflare, so it needs no public address and no open port.
 */
import { createHash, randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import {
  cloudflareReportSchema,
  type CloudflareState,
} from '@kloud/protocol/cloudflare'
import type { MeshServe } from '@kloud/protocol/mesh'
import type { User } from './auth.js'
import { pool, transaction } from './db.js'
import { client, type Tunnel } from './cloudflare-provider.js'
import { decryptDnsToken, encryptDnsToken } from './dns-provider.js'
import { publishingZone } from './dns.js'
import { nextRoutePort, targetLocation } from './mesh.js'
import { permissionTransaction } from './permissions.js'
import { digest } from './security.js'
import { startedAs } from './runtime-names.js'

type Database = Pick<PoolClient, 'query'>

export async function migrateCloudflareTunnels(db: Database) {
  if (
    (await db.query('SELECT version FROM migrations WHERE version=38')).rowCount
  )
    return
  await db.query(`
    CREATE TABLE cloudflare_tunnels (
      id uuid PRIMARY KEY, external_id text NOT NULL, account_id text NOT NULL,
      connector_id uuid NOT NULL REFERENCES connectors ON DELETE CASCADE,
      provider_id uuid NOT NULL REFERENCES dns_providers ON DELETE CASCADE,
      encrypted_token text NOT NULL, stale boolean NOT NULL DEFAULT false,
      UNIQUE(connector_id,provider_id,account_id)
    );
    CREATE TABLE cloudflare_status (
      connector_id uuid PRIMARY KEY REFERENCES connectors ON DELETE CASCADE,
      status jsonb NOT NULL, reported timestamptz NOT NULL
    );
    -- DNS records of removed routes, kept until Cloudflare confirms removal.
    CREATE TABLE cloudflare_cleanup (
      tunnel uuid NOT NULL REFERENCES cloudflare_tunnels ON DELETE CASCADE,
      zone text NOT NULL, record text NOT NULL, PRIMARY KEY(zone,record)
    );
    ALTER TABLE service_domains ADD COLUMN cloudflare_tunnel uuid REFERENCES cloudflare_tunnels ON DELETE CASCADE;
    ALTER TABLE service_domains ADD COLUMN cloudflare_record jsonb;
    ALTER TABLE tunnels ADD COLUMN cloudflare_tunnel uuid REFERENCES cloudflare_tunnels ON DELETE CASCADE;
    ALTER TABLE tunnels ADD COLUMN cloudflare_record jsonb;
    -- A Cloudflare route does not need its server in the private network.
    ALTER TABLE tunnels DROP CONSTRAINT tunnels_connector_id_fkey;
    ALTER TABLE tunnels DROP CONSTRAINT tunnels_entry_connector_fkey;
    ALTER TABLE tunnels ADD FOREIGN KEY(connector_id) REFERENCES connectors ON DELETE CASCADE;
    ALTER TABLE tunnels ADD FOREIGN KEY(entry_connector) REFERENCES connectors ON DELETE CASCADE;
    DROP INDEX tunnels_hostname;
    CREATE UNIQUE INDEX tunnels_hostname ON tunnels((entry->>'hostname')) WHERE entry->>'kind'<>'port';
    -- Services, projects and routes are deleted in many places. All of them
    -- must take the public DNS record along.
    CREATE FUNCTION cloudflare_route_removed() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF OLD.cloudflare_tunnel IS NOT NULL AND OLD.cloudflare_record IS NOT NULL
        AND EXISTS (SELECT 1 FROM cloudflare_tunnels WHERE id=OLD.cloudflare_tunnel) THEN
        INSERT INTO cloudflare_cleanup(tunnel,zone,record)
          VALUES(OLD.cloudflare_tunnel,OLD.cloudflare_record->>'zone',OLD.cloudflare_record->>'id')
          ON CONFLICT DO NOTHING;
        UPDATE cloudflare_tunnels SET stale=true WHERE id=OLD.cloudflare_tunnel;
      END IF;
      RETURN NULL;
    END $$;
    CREATE TRIGGER cloudflare_domain_removed AFTER DELETE ON service_domains
      FOR EACH ROW EXECUTE FUNCTION cloudflare_route_removed();
    CREATE TRIGGER cloudflare_tunnel_removed AFTER DELETE ON tunnels
      FOR EACH ROW EXECUTE FUNCTION cloudflare_route_removed();
    INSERT INTO migrations(version) VALUES(38);
  `)
}

/** Every route a server forwards for Cloudflare, in the order it is hashed. */
async function forwards(db: Database, connector: string): Promise<MeshServe[]> {
  const services = (
    await db.query(
      `SELECT id,mesh_port,${startedAs},config FROM service_domains d WHERE connector_id=$1 AND cloudflare_tunnel IS NOT NULL ORDER BY id`,
      [connector],
    )
  ).rows.map((route) => ({
    key: route.id,
    port: route.mesh_port,
    local: true,
    container: route.config.container,
    ...(route.config.network ? { network: route.config.network } : {}),
    project: route.project,
    service: route.service,
    target_port: route.config.port,
  }))
  const external = (
    await db.query(
      'SELECT id,mesh_port,target FROM tunnels WHERE connector_id=$1 AND cloudflare_tunnel IS NOT NULL ORDER BY id',
      [connector],
    )
  ).rows.map(({ id, mesh_port, target }) => ({
    key: id,
    port: mesh_port,
    local: true,
    ...targetLocation(target),
    target_port: target.port,
  }))
  return [...services, ...external]
}
const hash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex')

/** Whether a server already forwards to the containers its routes now name. */
export async function cloudflareApplied(db: Database, connector: string) {
  const status = (
    await db.query(
      'SELECT status FROM cloudflare_status WHERE connector_id=$1',
      [connector],
    )
  ).rows[0]?.status
  const rules = await forwards(db, connector)
  return (
    !!status &&
    !status.error &&
    status.applied === hash(rules) &&
    !rules.some((rule) => rule.service && status.services?.[rule.key])
  )
}
const tunnelRow = async (db: Database, id: string) =>
  (
    await db.query(
      `SELECT t.id,t.external_id,t.account_id,t.connector_id,p.encrypted_token AS provider_token
       FROM cloudflare_tunnels t JOIN dns_providers p ON p.id=t.provider_id WHERE t.id=$1`,
      [id],
    )
  ).rows[0] as Tunnel | undefined
/** Tell Cloudflare which hostname belongs to which local port. */
async function publishRoutes(db: Database, tunnel: Tunnel) {
  const routes = (
    await db.query(
      `SELECT config->>'hostname' AS hostname,mesh_port FROM service_domains WHERE cloudflare_tunnel=$1
       UNION ALL SELECT entry->>'hostname',mesh_port FROM tunnels WHERE cloudflare_tunnel=$1 ORDER BY 1`,
      [tunnel.id],
    )
  ).rows
  await client(tunnel.provider_token).configureTunnel(
    tunnel.account_id,
    tunnel.external_id,
    routes.map(({ hostname, mesh_port }) => ({
      hostname,
      service: `http://127.0.0.1:${mesh_port}`,
    })),
  )
}

export interface PublishRequest {
  // Null for something that is not part of a project.
  project: string | null
  connector: string
  zone: string
  hostname: string
}
/**
 * `authorize` runs in both transactions. The tunnel is saved on its own first:
 * it exists at Cloudflare from then on, even when a later step fails.
 */
export async function publishThroughCloudflare(
  user: User,
  request: PublishRequest,
  authorize: (db: PoolClient, actor: User) => Promise<void>,
  insert: (
    db: PoolClient,
    route: { id: string; port: number; tunnel: string },
  ) => Promise<void>,
  table: 'service_domains' | 'tunnels',
) {
  const { connector, hostname } = request
  const check = async (db: PoolClient, actor: User) => {
    await db.query('SELECT pg_advisory_xact_lock(842196)')
    await authorize(db, actor)
    const zone = await publishingZone(
      db,
      actor,
      request.project,
      request.zone,
      hostname,
    )
    const used = await db.query(
      `SELECT 1 FROM service_domains WHERE config->>'hostname'=$1
       UNION ALL SELECT 1 FROM tunnels WHERE entry->>'hostname'=$1 LIMIT 1`,
      [hostname],
    )
    if (used.rowCount)
      throw new HTTPException(409, { message: 'This domain is already used' })
    return zone
  }
  const tunnelId = await permissionTransaction(user, async (db, actor) => {
    const zone = await check(db, actor)
    const host = (
      await db.query(
        'SELECT name,capabilities FROM connectors WHERE id=$1 AND NOT revoked',
        [connector],
      )
    ).rows[0]
    if (!host?.capabilities.includes('cloudflare-v1'))
      throw new HTTPException(409, {
        message: 'Update the connector on this server first',
      })
    if (!zone.account_id)
      throw new HTTPException(409, {
        message:
          'Choose Discover zones for this Cloudflare connection again, then retry',
      })
    const found = (
      await db.query(
        'SELECT id FROM cloudflare_tunnels WHERE connector_id=$1 AND provider_id=$2 AND account_id=$3',
        [connector, zone.provider_id, zone.account_id],
      )
    ).rows[0]
    if (found) return found.id as string
    const id = randomUUID()
    const created = await client(zone.encrypted_token).createTunnel(
      zone.account_id,
      `kloud-${host.name}-${id.slice(0, 8)}`.slice(0, 100),
    )
    await db.query(
      'INSERT INTO cloudflare_tunnels(id,external_id,account_id,connector_id,provider_id,encrypted_token) VALUES($1,$2,$3,$4,$5,$6)',
      [
        id,
        created.id,
        zone.account_id,
        connector,
        zone.provider_id,
        encryptDnsToken(created.token),
      ],
    )
    return id
  })
  const id = randomUUID()
  await permissionTransaction(user, async (db, actor) => {
    const zone = await check(db, actor)
    const tunnel = await tunnelRow(db, tunnelId)
    if (!tunnel) throw new HTTPException(409, { message: 'Try again' })
    // Set first, so that a failure below leaves the next sweep to undo it.
    await insert(db, { id, port: await nextRoutePort(db), tunnel: tunnel.id })
    try {
      await publishRoutes(db, tunnel)
      const record = await client(zone.encrypted_token).publishTunnel(
        zone.external_id,
        hostname,
        tunnel.external_id,
      )
      await db.query(`UPDATE ${table} SET cloudflare_record=$2 WHERE id=$1`, [
        id,
        { zone: zone.external_id, id: record.id },
      ])
    } catch (error) {
      await pool.query('UPDATE cloudflare_tunnels SET stale=true WHERE id=$1', [
        tunnel.id,
      ])
      throw error
    }
  })
  return id
}

/** Points domains to the tunnel of another server, in the same DNS records. */
export async function followToServer(
  db: PoolClient,
  domains: string[],
  connector: string,
) {
  for (const id of domains) {
    const route = (
      await db.query(
        'SELECT cloudflare_tunnel,cloudflare_record FROM service_domains WHERE id=$1 FOR UPDATE',
        [id],
      )
    ).rows[0]
    const old = (
      await db.query('SELECT * FROM cloudflare_tunnels WHERE id=$1', [
        route.cloudflare_tunnel,
      ])
    ).rows[0]
    const provider = (await tunnelRow(db, old.id))!.provider_token
    let next = (
      await db.query(
        'SELECT id FROM cloudflare_tunnels WHERE connector_id=$1 AND provider_id=$2 AND account_id=$3',
        [connector, old.provider_id, old.account_id],
      )
    ).rows[0]?.id as string | undefined
    if (!next) {
      next = randomUUID()
      const name = (
        await db.query('SELECT name FROM connectors WHERE id=$1', [connector])
      ).rows[0].name
      const created = await client(provider).createTunnel(
        old.account_id,
        `kloud-${name}-${next.slice(0, 8)}`.slice(0, 100),
      )
      await db.query(
        'INSERT INTO cloudflare_tunnels(id,external_id,account_id,connector_id,provider_id,encrypted_token) VALUES($1,$2,$3,$4,$5,$6)',
        [
          next,
          created.id,
          old.account_id,
          connector,
          old.provider_id,
          encryptDnsToken(created.token),
        ],
      )
    }
    await db.query(
      'UPDATE service_domains SET connector_id=$2,cloudflare_tunnel=$3 WHERE id=$1',
      [id, connector, next],
    )
    const tunnel = (await tunnelRow(db, next))!
    await publishRoutes(db, tunnel)
    if (route.cloudflare_record)
      await client(provider).followTunnel(
        route.cloudflare_record.zone,
        route.cloudflare_record.id,
        tunnel.external_id,
      )
    await db.query('UPDATE cloudflare_tunnels SET stale=true WHERE id=$1', [
      old.id,
    ])
  }
}

/** Removes public records of deleted routes. Retried until it succeeds. */
export async function sweepCloudflare() {
  const pending = (
    await pool.query('SELECT id FROM cloudflare_tunnels WHERE stale LIMIT 20')
  ).rows
  for (const { id } of pending)
    await transaction(async (db) => {
      const locked = await db.query(
        'SELECT 1 FROM cloudflare_tunnels WHERE id=$1 AND stale FOR UPDATE SKIP LOCKED',
        [id],
      )
      const tunnel = locked.rowCount ? await tunnelRow(db, id) : undefined
      if (!tunnel) return
      const cloudflare = client(tunnel.provider_token)
      const records = (
        await db.query(
          'SELECT zone,record FROM cloudflare_cleanup WHERE tunnel=$1',
          [id],
        )
      ).rows
      for (const { zone, record } of records) {
        await cloudflare
          .unpublishTunnel(zone, record, tunnel.external_id)
          .catch((error) => {
            if (!(error instanceof HTTPException && error.status === 404))
              throw error
          })
        await db.query(
          'DELETE FROM cloudflare_cleanup WHERE zone=$1 AND record=$2',
          [zone, record],
        )
      }
      await publishRoutes(db, tunnel)
      await db.query('UPDATE cloudflare_tunnels SET stale=false WHERE id=$1', [
        id,
      ])
    }).catch((error) =>
      console.error('Cloudflare cleanup failed:', error.message),
    )
}
export const cloudflareWorker = new Hono()
cloudflareWorker.post('/connectors/cloudflare/sync', async (c) => {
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
  const status = cloudflareReportSchema.parse(await c.req.json())
  const rules = await forwards(pool, connector)
  if (rules.length)
    await pool.query(
      'INSERT INTO cloudflare_status(connector_id,status,reported) VALUES($1,$2,now()) ON CONFLICT(connector_id) DO UPDATE SET status=$2,reported=now()',
      [connector, status],
    )
  const tunnels = (
    await pool.query(
      `SELECT id,encrypted_token FROM cloudflare_tunnels t WHERE connector_id=$1
        AND (EXISTS(SELECT 1 FROM service_domains WHERE cloudflare_tunnel=t.id) OR EXISTS(SELECT 1 FROM tunnels WHERE cloudflare_tunnel=t.id)) ORDER BY id`,
      [connector],
    )
  ).rows
  return c.json({
    desired: hash(rules),
    forwards: rules,
    tunnels: tunnels.map(({ id, encrypted_token }) => ({
      id,
      token: decryptDnsToken(encrypted_token),
    })),
  } satisfies CloudflareState)
})
