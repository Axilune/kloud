/**
 * Names below one domain that all lead to the same server, such as
 * *.apps.example.com. They share one certificate, so a single name never shows
 * up in the public lists of certificates, and needs no DNS record of its own.
 */
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { domainSchema } from '@kloud/protocol/platform'
import { isPublicIPv4 } from '@kloud/protocol/addresses'
import {
  acmeDirectory,
  explainAcme,
  newAccountKey,
  orderCertificate,
  visibleRecord,
} from './acme.js'
import { requireUser, type Env, type User } from './auth.js'
import { certificateBody, readCertificate } from './certificates.js'
import { pool } from './db.js'
import { CloudflareDns, decryptDnsToken } from './dns-provider.js'
import {
  demandServer,
  hasServer,
  permissionTransaction,
  projectAccess,
} from './permissions.js'
import { seal, unseal } from './platform-secrets.js'

type Database = Pick<PoolClient, 'query'>
export async function migrateWildcards(db: Database) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=62')).rowCount)
    return
  await db.query(`
    CREATE TABLE wildcard_domains (
      id uuid PRIMARY KEY,
      -- Without the star in front.
      name text UNIQUE NOT NULL,
      -- Where visitors of every name below it arrive.
      connector_id uuid NOT NULL REFERENCES connectors ON DELETE CASCADE,
      -- The connected domain that proves ownership. Without one, somebody
      -- uploads the certificate.
      zone_id uuid REFERENCES dns_zones ON DELETE SET NULL,
      certificate text, encrypted_key text, fingerprint text, issuer text,
      issued timestamptz, expires timestamptz,
      uploaded boolean NOT NULL DEFAULT false,
      error text, failures integer NOT NULL DEFAULT 0,
      next_try timestamptz NOT NULL DEFAULT now(),
      created_by uuid REFERENCES users ON DELETE SET NULL,
      created timestamptz NOT NULL DEFAULT now()
    );
    -- Spaces of other people that may use it. Your own projects always can.
    CREATE TABLE wildcard_spaces (
      wildcard uuid REFERENCES wildcard_domains ON DELETE CASCADE,
      space uuid REFERENCES spaces ON DELETE CASCADE,
      PRIMARY KEY(wildcard,space)
    );
    CREATE TABLE acme_accounts (directory text PRIMARY KEY, encrypted_key text NOT NULL);
    INSERT INTO migrations(version) VALUES(62);
  `)
}

const addressOf = (server: {
  dns_targets?: { ipv4?: string | null }
  public_addresses?: { ipv4?: { address: string | null } } | null
}) => server.dns_targets?.ipv4 || server.public_addresses?.ipv4?.address || null

const refuse = (message: string, status: 400 | 403 | 404 | 409 = 409) =>
  new HTTPException(status, { message })
const parent = (hostname: string) => hostname.slice(hostname.indexOf('.') + 1)

/** The closest wildcard that a name is below, at any depth. */
export async function wildcardAbove(db: Database, hostname: string) {
  const row = (
    await db.query<{ id: string; name: string; connector_id: string }>(
      `SELECT id,name,connector_id FROM wildcard_domains WHERE $1=name OR right($1,length(name)+1)='.'||name ORDER BY length(name) DESC LIMIT 1`,
      [hostname],
    )
  ).rows[0]
  return row && { ...row, covers: parent(hostname) === row.name }
}
/** Called with the names locked. Everything below a wildcard arrives there. */
export async function demandWildcardServer(
  db: Database,
  hostname: string,
  connector: string,
) {
  const above = await wildcardAbove(db, hostname)
  if (!above?.covers || above.connector_id === connector) return
  const server = (
    await db.query('SELECT name FROM connectors WHERE id=$1', [
      above.connector_id,
    ])
  ).rows[0]
  throw refuse(
    `Names below ${above.name} lead to ${server?.name}. Let visitors arrive there, or use another name.`,
  )
}
export async function spaceMayUse(
  db: Database,
  wildcard: string,
  space: string,
) {
  return !!(
    await db.query(
      'SELECT 1 FROM wildcard_spaces WHERE wildcard=$1 AND space=$2',
      [wildcard, space],
    )
  ).rowCount
}

const covered = `SELECT names.hostname,w.* FROM unnest($1::text[]) AS names(hostname) JOIN wildcard_domains w
  ON w.name=substr(names.hostname,strpos(names.hostname,'.')+1) AND w.connector_id=$2`
/**
 * What a server may show for names that share a certificate. It must never get
 * one for a single name there, because that would publish the name.
 */
export async function wildcardCertificates(
  db: Database,
  connector: string,
  hostnames: string[],
) {
  const rows = (await db.query(covered, [[...new Set(hostnames)], connector]))
    .rows
  return {
    held: rows.map((row) => row.hostname as string).sort(),
    ready: rows
      .filter((row) => row.fingerprint)
      .map((row) => ({
        hostname: row.hostname as string,
        fingerprint: row.fingerprint as string,
      })),
  }
}
export async function wildcardCertificateFor(
  db: Database,
  connector: string,
  hostname: string,
) {
  const row = (await db.query(covered, [[hostname], connector])).rows[0]
  return row?.encrypted_key
    ? {
        certificate: row.certificate as string,
        private_key: unseal(row.encrypted_key) as string,
        fingerprint: row.fingerprint as string,
      }
    : undefined
}

async function store(
  db: Database,
  id: string,
  hostname: string,
  input: z.infer<typeof certificateBody>,
  uploaded: boolean,
) {
  const value = readCertificate(input, hostname)
  await db.query(
    `UPDATE wildcard_domains SET certificate=$2,encrypted_key=$3,fingerprint=$4,issuer=$5,expires=$6,uploaded=$7,issued=now(),error=NULL,failures=0,next_try=now() WHERE id=$1`,
    [
      id,
      value.certificate,
      seal(value.private_key),
      value.fingerprint,
      value.issuer,
      value.expires,
      uploaded,
    ],
  )
  return value
}

/** How records are made. Tests bring their own. */
export interface Prover {
  (
    zone: {
      name: string
      external_id: string
      token: string
      provider: string
    },
    name: string,
    value: string,
  ): Promise<() => Promise<void>>
}
const proveInCloudflare: Prover = async (zone, name, value) => {
  const client = new CloudflareDns(zone.token, undefined, zone.provider)
  const record = await client.create(zone.external_id, {
    type: 'TXT',
    name,
    content: `"${value}"`,
    ttl: 60,
  } as never)
  const remove = () => client.delete(zone.external_id, record.id)
  try {
    await visibleRecord(zone.name, name, value)
  } catch (error) {
    await remove().catch(() => {})
    throw error
  }
  return remove
}
async function accountKey(directory: string) {
  await pool.query(
    'INSERT INTO acme_accounts(directory,encrypted_key) VALUES($1,$2) ON CONFLICT DO NOTHING',
    [directory, seal(newAccountKey())],
  )
  return unseal(
    (
      await pool.query(
        'SELECT encrypted_key FROM acme_accounts WHERE directory=$1',
        [directory],
      )
    ).rows[0].encrypted_key,
  ) as string
}
/** Gets and renews certificates, one after the other. */
export async function renewWildcards(
  prove: Prover = proveInCloudflare,
  signal?: AbortSignal,
) {
  for (;;) {
    // Claimed first, so two dashboards on one database never ask twice. A
    // third of its life is left when it is due, as Let's Encrypt recommends.
    const row = (
      await pool.query(
        `UPDATE wildcard_domains w SET next_try=now()+interval '30 minutes' FROM dns_zones z JOIN dns_providers p ON p.id=z.provider_id
         WHERE z.id=w.zone_id AND w.id=(SELECT id FROM wildcard_domains WHERE zone_id IS NOT NULL AND NOT uploaded AND next_try<=now()
           AND (expires IS NULL OR expires-now()<(expires-issued)/3) ORDER BY next_try FOR UPDATE SKIP LOCKED LIMIT 1)
         RETURNING w.id,w.name,w.failures,z.name AS zone,z.external_id,p.id AS provider,p.encrypted_token,p.enabled`,
      )
    ).rows[0]
    if (!row) return
    const hostname = `*.${row.name}`
    try {
      if (!row.enabled)
        throw new Error(
          'The Cloudflare connection of this domain is turned off.',
        )
      const directory = acmeDirectory()
      const files = await orderCertificate({
        directory,
        accountKey: await accountKey(directory),
        hostname,
        prove: (name, value) =>
          prove(
            {
              name: row.zone,
              external_id: row.external_id,
              token: decryptDnsToken(row.encrypted_token),
              provider: row.provider,
            },
            name,
            value,
          ),
        signal,
      })
      await store(pool, row.id, hostname, files, false)
    } catch (error) {
      if (signal?.aborted) return
      const limited = (error as { kind?: string }).kind === 'rateLimited'
      const wait = limited
        ? Math.max((error as { retryAfter?: number }).retryAfter ?? 0, 6 * 3600)
        : Math.min(600 * 2 ** row.failures, 12 * 3600)
      await pool.query(
        `UPDATE wildcard_domains SET error=$2,failures=failures+1,next_try=now()+make_interval(secs=>$3) WHERE id=$1`,
        [row.id, explainAcme(error, row.name).slice(0, 500), wait],
      )
    }
  }
}
let working: Promise<void> | undefined
export const wildcardTick = () =>
  (working ??= renewWildcards().finally(() => {
    working = undefined
  }))
const soon = () =>
  void wildcardTick().catch((error) =>
    console.error('Wildcard certificates failed:', error.message),
  )

const list = (db: Database, where: string, values: unknown[]) =>
  db.query(
    `SELECT w.id,w.name,w.connector_id,c.name AS server,w.zone_id,w.uploaded,w.issuer,w.expires,w.error,
      w.fingerprint IS NOT NULL AND w.expires>now() AS ready,
      (SELECT count(*)::int FROM service_domains d WHERE d.connector_id=w.connector_id AND d.cloudflare_tunnel IS NULL AND substr(d.config->>'hostname',strpos(d.config->>'hostname','.')+1)=w.name)
       +(SELECT count(*)::int FROM tunnels t WHERE t.entry_connector=w.connector_id AND t.entry->>'kind'='domain' AND substr(t.entry->>'hostname',strpos(t.entry->>'hostname','.')+1)=w.name) AS used,
      ARRAY(SELECT space FROM wildcard_spaces s WHERE s.wildcard=w.id) AS spaces
     FROM wildcard_domains w JOIN connectors c ON c.id=w.connector_id WHERE ${where} ORDER BY w.name`,
    values,
  )
/** What needs somebody: no certificate, or one that soon ends. */
export async function wildcardProblems(db: Database) {
  return (
    await db.query<{
      id: string
      name: string
      detail: string
      problem: boolean
    }>(
      `SELECT id,name,expires IS NULL OR expires<now() AS problem,
        COALESCE(error,CASE WHEN expires<now() THEN 'Its certificate has expired.' ELSE 'Its certificate ends on '||to_char(expires,'YYYY-MM-DD')||'.' END) AS detail
       FROM wildcard_domains WHERE error IS NOT NULL AND (expires IS NULL OR expires<now()+interval '20 days')
        OR (uploaded OR zone_id IS NULL) AND expires<now()+interval '14 days' ORDER BY name`,
    )
  ).rows
}

export const wildcards = new Hono<Env>()
wildcards.use('/wildcards', requireUser)
wildcards.use('/wildcards/*', requireUser)
wildcards.use('/wildcard-names', requireUser)
const uuid = z.uuid()
const one = async (db: Database, id: string) => {
  const row = (
    await db.query('SELECT * FROM wildcard_domains WHERE id=$1 FOR UPDATE', [
      uuid.parse(id),
    ])
  ).rows[0]
  if (!row) throw refuse('Wildcard domain not found', 404)
  return row
}
wildcards.get('/wildcards', async (c) => {
  demandServer(c.get('user'), 'dns.manage')
  const servers = (
    await pool.query(
      `SELECT id,name,public_addresses,dns_targets,'wildcards-v1'=ANY(capabilities) AS able FROM connectors WHERE NOT revoked ORDER BY name`,
    )
  ).rows
  return c.json({
    wildcards: (await list(pool, 'true', [])).rows,
    servers: servers.map((server) => ({
      id: server.id,
      name: server.name,
      able: server.able,
      address: addressOf(server),
    })),
    zones: (
      await pool.query(
        'SELECT z.id,z.name FROM dns_zones z JOIN dns_providers p ON p.id=z.provider_id WHERE p.owner_project IS NULL AND p.enabled ORDER BY z.name',
      )
    ).rows,
    spaces: (await pool.query('SELECT id,name FROM spaces ORDER BY name')).rows,
  })
})
/** What somebody can pick from for an app in a project, or for a new one. */
wildcards.get('/wildcard-names', async (c) => {
  const user = c.get('user')
  const { project, space } = z
    .object({ project: z.string().max(100).optional(), space: uuid.optional() })
    .strict()
    .parse(c.req.query())
  if (project) {
    if (!(await projectAccess(user, project)))
      throw refuse('Project not found', 404)
  } else if (!hasServer(user, 'projects.manage')) {
    const member =
      space &&
      (
        await pool.query(
          'SELECT 1 FROM space_members WHERE space=$1 AND user_id=$2',
          [space, user.id],
        )
      ).rowCount
    if (!member) return c.json([])
  }
  const rows = (
    await pool.query(
      `SELECT w.id,w.name,w.connector_id,c.name AS server,w.fingerprint IS NOT NULL AND w.expires>now() AS ready,w.expires
       FROM wildcard_domains w JOIN connectors c ON c.id=w.connector_id AND NOT c.revoked,
        (SELECT CASE WHEN $1::text IS NULL THEN $2::uuid ELSE (SELECT space FROM projects WHERE slug=$1) END AS id) AS place
       WHERE place.id IS NULL OR EXISTS(SELECT 1 FROM wildcard_spaces s WHERE s.wildcard=w.id AND s.space=place.id) ORDER BY w.name`,
      [project ?? null, space ?? null],
    )
  ).rows
  return c.json(rows)
})
wildcards.post('/wildcards', async (c) => {
  const body = z
    .object({
      name: z
        .string()
        .trim()
        .toLowerCase()
        .transform((name) => name.replace(/^\*\./, '')),
      connector_id: uuid,
      zone: uuid.nullable(),
      // Also make the DNS record that leads every name to the server.
      record: z.boolean().default(false),
    })
    .strict()
    .parse(await c.req.json())
  const name = domainSchema.parse({
    hostname: body.name,
    port: 1,
    container: 'x',
  }).hostname
  // A record below it has to stay a valid name.
  if (name.length > 200) throw refuse('This name is too long', 400)
  const id = randomUUID()
  await permissionTransaction(c.get('user'), async (db, actor) => {
    demandServer(actor, 'dns.manage')
    demandServer(actor, 'connectors.manage')
    await db.query('SELECT pg_advisory_xact_lock(842196)')
    const server = (
      await db.query(
        'SELECT name,capabilities,public_addresses,dns_targets FROM connectors WHERE id=$1 AND NOT revoked',
        [body.connector_id],
      )
    ).rows[0]
    if (!server) throw refuse('Server not found', 404)
    if (!server.capabilities.includes('wildcards-v1'))
      throw refuse('Update the connector on this server first')
    if (
      (await db.query('SELECT 1 FROM wildcard_domains WHERE name=$1', [name]))
        .rowCount
    )
      throw refuse('This domain is already here')
    let zone
    if (body.zone) {
      zone = (
        await db.query(
          `SELECT z.*,p.encrypted_token FROM dns_zones z JOIN dns_providers p ON p.id=z.provider_id WHERE z.id=$1 AND p.owner_project IS NULL AND p.enabled`,
          [body.zone],
        )
      ).rows[0]
      if (!zone) throw refuse('Connected domain not found', 404)
      if (name !== zone.name && !name.endsWith(`.${zone.name}`))
        throw refuse(`Choose a name that ends in ${zone.name}`, 400)
    }
    await db.query(
      'INSERT INTO wildcard_domains(id,name,connector_id,zone_id,created_by) VALUES($1,$2,$3,$4,$5)',
      [id, name, body.connector_id, zone?.id ?? null, actor.id],
    )
    if (!zone || !body.record) return
    const address = addressOf(server)
    if (!address || !isPublicIPv4(address))
      throw refuse(
        `Kloud does not know the public address of ${server.name}. Enter it in the settings of the server, or make the DNS record yourself.`,
      )
    // Last, so that nothing is left at Cloudflare when something else fails.
    const client = new CloudflareDns(
      decryptDnsToken(zone.encrypted_token),
      undefined,
      zone.provider_id,
    )
    const existing = (await client.records(zone.external_id)).filter(
      (item) =>
        item.name.toLowerCase() === `*.${name}` &&
        ['A', 'AAAA', 'CNAME'].includes(item.type),
    )
    if (
      existing.some(
        (item) => item.type !== 'A' || item.content !== address || item.proxied,
      )
    )
      throw refuse(
        `*.${name} already has a DNS record that leads elsewhere. Change it under DNS records first, or turn off creating the record.`,
      )
    if (!existing.length)
      await client.create(zone.external_id, {
        type: 'A',
        name: `*.${name}`,
        content: address,
        ttl: 1,
        proxied: false,
      } as never)
  })
  soon()
  return c.json({ id }, 201)
})
wildcards.put('/wildcards/:id/spaces', async (c) => {
  const { spaces } = z
    .object({ spaces: z.array(uuid).max(200) })
    .strict()
    .parse(await c.req.json())
  await permissionTransaction(c.get('user'), async (db, actor) => {
    demandServer(actor, 'dns.manage')
    const row = await one(db, c.req.param('id'))
    await db.query('DELETE FROM wildcard_spaces WHERE wildcard=$1', [row.id])
    await db.query(
      'INSERT INTO wildcard_spaces(wildcard,space) SELECT $1,id FROM spaces WHERE id=ANY($2::uuid[])',
      [row.id, spaces],
    )
  })
  return c.json({ saved: true })
})
wildcards.put('/wildcards/:id/certificate', async (c) => {
  const body = certificateBody.parse(await c.req.json())
  return c.json(
    await permissionTransaction(c.get('user'), async (db, actor) => {
      demandServer(actor, 'dns.manage')
      const row = await one(db, c.req.param('id'))
      const { warning } = await store(db, row.id, `*.${row.name}`, body, true)
      return { warning }
    }),
  )
})
/** Asks Let's Encrypt again, also after an own certificate. */
wildcards.post('/wildcards/:id/renew', async (c) => {
  await permissionTransaction(c.get('user'), async (db, actor) => {
    demandServer(actor, 'dns.manage')
    const row = await one(db, c.req.param('id'))
    if (!row.zone_id)
      throw refuse(
        'Connect the domain with Cloudflare first, or upload a certificate',
      )
    await db.query(
      `UPDATE wildcard_domains SET next_try=now(),error=NULL,uploaded=false,
        expires=CASE WHEN uploaded THEN NULL ELSE expires END,
        certificate=CASE WHEN uploaded THEN NULL ELSE certificate END,
        encrypted_key=CASE WHEN uploaded THEN NULL ELSE encrypted_key END,
        fingerprint=CASE WHEN uploaded THEN NULL ELSE fingerprint END,
        issuer=CASE WHEN uploaded THEN NULL ELSE issuer END WHERE id=$1`,
      [row.id],
    )
  })
  soon()
  return c.json({ ok: true })
})
wildcards.delete('/wildcards/:id', async (c) => {
  await permissionTransaction(c.get('user'), async (db, actor: User) => {
    demandServer(actor, 'dns.manage')
    await db.query('SELECT pg_advisory_xact_lock(842196)')
    const row = await one(db, c.req.param('id'))
    const { used } = (await list(db, 'w.id=$1', [row.id])).rows[0]
    // Without it, the server would get a public certificate for each name.
    if (used)
      throw refuse(
        `${used === 1 ? 'One address uses' : `${used} addresses use`} this domain. Remove ${used === 1 ? 'it' : 'them'} from the apps first.`,
      )
    await db.query('DELETE FROM wildcard_domains WHERE id=$1', [row.id])
  })
  return c.json({ removed: true })
})
