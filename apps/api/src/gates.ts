/**
 * A login in front of a domain. The server that receives the visitors checks
 * it, so it also works while this dashboard is off.
 */
import { randomBytes, scrypt } from 'node:crypto'
import { promisify } from 'node:util'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import type { Gate, GateBody } from '@kloud/protocol/gate'
import { seal, unseal } from './platform-secrets.js'

type Database = Pick<PoolClient, 'query'>
export async function migrateGates(db: Database) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=63')).rowCount)
    return
  await db.query(`
    CREATE TABLE domain_gates (
      hostname text PRIMARY KEY, mode text NOT NULL,
      -- Usernames with a hash of each password.
      logins jsonb NOT NULL,
      -- Paths that need no login.
      open jsonb NOT NULL DEFAULT '[]',
      -- Signs the cookies of people who are logged in.
      encrypted_secret text NOT NULL,
      updated_by uuid REFERENCES users ON DELETE SET NULL,
      updated timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO migrations(version) VALUES(63);
  `)
}
const derive = promisify(
  scrypt as (
    password: string,
    salt: Buffer,
    length: number,
    options: object,
    done: (error: Error | null, key: Buffer) => void,
  ) => void,
)
async function hashOf(password: string) {
  const salt = randomBytes(16)
  const key = await derive(password.normalize('NFC'), salt, 32, {
    N: 16384,
    r: 8,
    p: 1,
  })
  return `scrypt:16384:8:1:${salt.toString('base64url')}:${key.toString('base64url')}`
}
const able = (db: Database, connector: string) =>
  db.query(
    "SELECT 1 FROM connectors WHERE id=$1 AND 'gate-v1'=ANY(capabilities)",
    [connector],
  )
/** The caller has checked that this person may change the hostname. */
export async function saveGate(
  db: Database,
  user: string,
  connector: string,
  hostname: string,
  body: GateBody,
) {
  if (!(await able(db, connector)).rowCount)
    throw new HTTPException(409, {
      message: 'Update the connector on this server first',
    })
  const before = (
    await db.query(
      'SELECT logins,encrypted_secret FROM domain_gates WHERE hostname=$1 FOR UPDATE',
      [hostname],
    )
  ).rows[0] as { logins: Gate['logins']; encrypted_secret: string } | undefined
  const logins = []
  for (const { username, password } of body.logins) {
    const hash = password
      ? await hashOf(password)
      : before?.logins.find((login) => login.username === username)?.hash
    if (!hash)
      throw new HTTPException(400, {
        message: username
          ? `Enter a password for ${username}`
          : 'Enter a password',
      })
    logins.push({ username, hash })
  }
  await db.query(
    `INSERT INTO domain_gates(hostname,mode,logins,open,encrypted_secret,updated_by) VALUES($1,$2,$3,$4,$5,$6)
     ON CONFLICT(hostname) DO UPDATE SET mode=$2,logins=$3,open=$4,updated_by=$6,updated=now()`,
    [
      hostname,
      body.mode,
      JSON.stringify(logins),
      JSON.stringify(body.open),
      before?.encrypted_secret ?? seal(randomBytes(32).toString('base64url')),
      user,
    ],
  )
}
export const removeGate = (db: Database, hostname: string) =>
  db.query('DELETE FROM domain_gates WHERE hostname=$1', [hostname])
/** Visitors must not arrive at a server that would let everyone in. */
export async function demandGateKept(
  db: Database,
  hostname: string,
  connector: string,
) {
  const gate = await db.query('SELECT 1 FROM domain_gates WHERE hostname=$1', [
    hostname,
  ])
  if (gate.rowCount && !(await able(db, connector)).rowCount)
    throw new HTTPException(409, {
      message:
        'This domain needs a login, which that server cannot check yet. Update its connector first.',
    })
}
/**
 * Adds the login to the routes of a server. A server that does not know logins
 * does not get those routes at all.
 */
export async function withGates<T extends { config: { hostname: string } }>(
  db: Database,
  connector: string,
  routes: T[],
): Promise<(T & { gate?: Gate })[]> {
  const rows = (
    await db.query(
      'SELECT hostname,mode,logins,open,encrypted_secret FROM domain_gates WHERE hostname=ANY($1)',
      [routes.map((route) => route.config.hostname)],
    )
  ).rows
  if (!rows.length) return routes
  const known = !!(await able(db, connector)).rowCount
  const gates = new Map<string, Gate>(
    rows.map((row) => [
      row.hostname,
      {
        mode: row.mode,
        logins: row.logins,
        open: row.open,
        secret: unseal(row.encrypted_secret),
      },
    ]),
  )
  return routes.flatMap((route) => {
    const gate = gates.get(route.config.hostname)
    return !gate ? [route] : known ? [{ ...route, gate }] : []
  })
}
/** For lists: who may log in, without the hashes. */
export const gateColumn = (hostname: string) =>
  `(SELECT json_build_object('mode',g.mode,'open',g.open,'logins',(SELECT json_agg(l->>'username') FROM jsonb_array_elements(g.logins) l)) FROM domain_gates g WHERE g.hostname=${hostname}) AS gate`
