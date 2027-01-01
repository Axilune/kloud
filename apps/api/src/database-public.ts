/** Opens a database to the internet with only its username and password. */
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { protectedPorts, validCidr } from '@kloud/protocol/forwarding'
import { databaseEngines, type DatabaseEngine } from '@kloud/protocol/databases'
import { pool } from './db.js'
import { requireUser, type Env } from './auth.js'
import { demandDatabase } from './database-permissions.js'
import { permissionTransaction } from './permissions.js'
import { demandPortAllowed, spaceOf } from './space-limits.js'

type Database = Pick<PoolClient, 'query'>

export async function migrateDatabasePublic(db: Database) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=42')).rowCount)
    return
  await db.query(`
    CREATE TABLE database_public (
      resource uuid PRIMARY KEY REFERENCES database_resources ON DELETE CASCADE,
      port integer NOT NULL, sources jsonb NOT NULL DEFAULT '[]',
      generation uuid NOT NULL, applied uuid, error text, reported timestamptz,
      created timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO migrations(version) VALUES(42);
  `)
}

/** Ports of a server that something in Kloud already opens. */
export async function usedPorts(
  db: Database,
  connector: string,
  except: string,
) {
  const rows = (
    await db.query<{ port: number }>(
      `SELECT p.port FROM database_public p JOIN database_resources r ON r.id=p.resource WHERE r.connector_id=$1 AND p.resource<>$2
       UNION SELECT (config->>'port')::int FROM service_listeners WHERE connector_id=$1 AND config->>'protocol'='tcp' AND (config->>'enabled')::boolean
       UNION SELECT (entry->>'port')::int FROM tunnels WHERE entry_connector=$1 AND entry->>'kind'='port' AND entry->>'protocol'='tcp'`,
      [connector, except],
    )
  ).rows
  return new Set(rows.map((row) => row.port))
}

/** What others on the way can read, which depends on how each type signs in. */
const noteOf = (engine: DatabaseEngine) =>
  engine === 'libsql'
    ? 'libSQL sends the token without encryption, so only open it for IP addresses you trust.'
    : ['redis', 'valkey', 'keydb', 'clickhouse'].includes(engine)
      ? `${databaseEngines[engine].label} also sends the password itself without encryption, so only open it for IP addresses you trust.`
      : ['mysql', 'mariadb'].includes(engine)
        ? 'Most programs encrypt the connection by themselves, but they cannot check that they reached the right server.'
        : 'Connections are not encrypted. The password itself is never sent, but the data is readable along the way.'

export async function publicAccess(db: Database, id: string) {
  const row = (
    await db.query(
      `SELECT r.engine,p.port,p.sources,p.error,(p.applied=p.generation AND p.error IS NULL AND p.reported>now()-interval '60 seconds') AS open,
        COALESCE(split_part(n.endpoint,':',1),c.public_addresses->'ipv4'->>'address') AS hostname
       FROM database_public p JOIN database_resources r ON r.id=p.resource JOIN connectors c ON c.id=r.connector_id
       LEFT JOIN mesh_nodes n ON n.connector_id=c.id WHERE p.resource=$1`,
      [id],
    )
  ).rows[0]
  if (!row) return null
  return {
    hostname: row.hostname as string | null,
    port: row.port as number,
    sources: row.sources as string[],
    open: row.open === true,
    error: row.error as string | null,
    note: noteOf(row.engine),
  }
}

export const databasePublic = new Hono<Env>()
const path = '/projects/:project/databases/:id/public'
databasePublic.use(path, requireUser)
databasePublic.get(path, async (c) => {
  const id = z.string().uuid().parse(c.req.param('id'))
  await demandDatabase(c.get('user'), c.req.param('project'), 'read', id)
  return c.json({ public: await publicAccess(pool, id) })
})
databasePublic.put(path, async (c) => {
  const id = z.string().uuid().parse(c.req.param('id'))
  const project = c.req.param('project')
  const body = z
    .object({
      port: z
        .number()
        .int()
        .min(1024)
        .max(65535)
        .refine(
          (value) => !protectedPorts.includes(value),
          'This port is reserved for the server, the proxy or the private network',
        )
        .optional(),
      sources: z
        .array(
          z
            .string()
            .max(64)
            .refine(validCidr, 'Enter a range such as 203.0.113.0/24'),
        )
        .max(100)
        .default([]),
    })
    .strict()
    .parse(await c.req.json())
  const result = await permissionTransaction(
    c.get('user'),
    async (db, user) => {
      await demandDatabase(user, project, 'manage', id, db)
      // Locks the server, so two databases cannot pick the same port.
      const host = (
        await db.query(
          'SELECT c.id,c.capabilities,r.engine FROM connectors c JOIN database_resources r ON r.connector_id=c.id WHERE r.id=$1 AND r.project=$2 AND NOT c.revoked FOR UPDATE OF c',
          [id, project],
        )
      ).rows[0]
      if (!host?.capabilities.includes('database-public-v1'))
        throw new HTTPException(409, {
          message:
            'Update the connector on this server before opening a database',
        })
      const space = await spaceOf(db, project)
      const used = await usedPorts(db, host.id, id)
      const current = (
        await db.query('SELECT port FROM database_public WHERE resource=$1', [
          id,
        ])
      ).rows[0]?.port as number | undefined
      let port = body.port ?? current
      if (port === undefined) {
        const usual = databaseEngines[host.engine as DatabaseEngine].port
        const [from, to] =
          space?.limits.ports && !space.limits.trusted
            ? [space.limits.ports.from, space.limits.ports.to]
            : [usual, usual + 100]
        for (let next = from; next <= to && port === undefined; next++)
          if (!used.has(next) && !protectedPorts.includes(next)) port = next
      }
      // Without a range of its own, this also explains why a space cannot.
      demandPortAllowed(space, port ?? 0)
      if (port === undefined || used.has(port))
        throw new HTTPException(409, {
          message: 'This port is already used on that server',
        })
      await db.query(
        `INSERT INTO database_public(resource,port,sources,generation) VALUES($1,$2,$3,$4)
         ON CONFLICT(resource) DO UPDATE SET port=$2,sources=$3,generation=$4,error=NULL`,
        [id, port, JSON.stringify(body.sources), randomUUID()],
      )
      return publicAccess(db, id)
    },
  )
  return c.json({ public: result })
})
databasePublic.delete(path, async (c) => {
  const id = z.string().uuid().parse(c.req.param('id'))
  await permissionTransaction(c.get('user'), async (db, user) => {
    await demandDatabase(user, c.req.param('project'), 'manage', id, db)
    await db.query('DELETE FROM database_public WHERE resource=$1', [id])
  })
  return c.json({ public: null })
})

/** Stores what a server did, and answers what it should have open. */
export async function syncPublicDatabases(
  db: Database,
  connector: string,
  input: unknown,
) {
  const { reports } = z
    .object({
      reports: z
        .array(
          z
            .object({
              id: z.string().uuid(),
              generation: z.string().uuid(),
              error: z.string().max(500).nullable(),
            })
            .strict(),
        )
        .max(500),
    })
    .strict()
    .parse(input)
  for (const report of reports)
    await db.query(
      'UPDATE database_public p SET applied=$2,error=$3,reported=now() FROM database_resources r WHERE p.resource=$1 AND p.generation=$2 AND r.id=p.resource AND r.connector_id=$4',
      [report.id, report.generation, report.error, connector],
    )
  return {
    databases: (
      await db.query(
        'SELECT p.resource AS id,r.engine,COALESCE(r.runtime_project,r.project) AS project,r.project AS network,p.port,p.sources,p.generation FROM database_public p JOIN database_resources r ON r.id=p.resource WHERE r.connector_id=$1 ORDER BY p.resource',
        [connector],
      )
    ).rows,
  }
}
