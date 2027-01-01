/**
 * The file that holds a backup of Kloud itself. It contains the keys that open
 * every saved password, so it is encrypted as a whole unless someone chose not to.
 *
 * Layout: one line of JSON (readable), the encrypted content, a 16 byte tag.
 * The content is the length of the details, the details as JSON, and a
 * PostgreSQL archive. Without encryption, a SHA-256 of the whole file is at the
 * end instead of the tag, and the line names another format.
 */
import { spawn } from 'node:child_process'
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomInt,
  randomUUID,
  scrypt as scryptCallback,
} from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { open, rm, stat, writeFile, appendFile } from 'node:fs/promises'
import { PassThrough, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import pg from 'pg'

const scrypt = promisify(scryptCallback) as (
  code: string,
  salt: Buffer,
  length: number,
  options: object,
) => Promise<Buffer>
const format = 'kloud-backup-1'
const openFormat = 'kloud-backup-open-1'
export const keyNames = [
  'PLATFORM_ENCRYPTION_KEY',
  'AUTH_ENCRYPTION_KEY',
  'DNS_ENCRYPTION_KEY',
] as const
/** Not secret, and needed again on a new server. */
export const settingNames = [
  'PUBLIC_ORIGIN',
  'ALLOWED_ORIGINS',
  'WEBAUTHN_RP_ID',
  'GIT_PROVIDER_ORIGINS',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_FROM',
  'SMTP_USER',
  'SMTP_TLS',
] as const
// Sign-ins end with a restore, files on their way are only kept for a day, and
// old logs of apps would only make every backup larger.
const left = [
  'sessions',
  'database_transfers',
  'database_transfer_parts',
  'container_ends',
]

// Without letters and digits that look alike on paper.
const alphabet = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'
export const newRecoveryCode = () =>
  Array.from({ length: 8 }, () =>
    Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join(
      '',
    ),
  ).join('-')
export function readRecoveryCode(text: string) {
  const code = text.toUpperCase().replace(/[\s-]/g, '')
  return new RegExp(`^[${alphabet}]{32}$`).test(code) ? code : null
}
export const deriveKey = (code: string, salt: Buffer) =>
  scrypt(code, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 })

export interface BackupDetails {
  created: string
  /** The newest change to the database that this Kloud knew. */
  schema: number
  keys: Partial<Record<(typeof keyNames)[number], string>>
  settings: Partial<Record<(typeof settingNames)[number], string>>
  /** How many rows each table had, to compare with after a restore. */
  rows: Record<string, number>
}

/** What encrypts a file, or null for a file that anyone can read. */
export type BackupKey = { key: Buffer; salt: Buffer } | null

/** Puts a PostgreSQL archive and its details into one file. */
export async function seal(
  archive: string,
  path: string,
  details: BackupDetails,
  secret: BackupKey,
) {
  const iv = randomBytes(12)
  const head = Buffer.from(
    JSON.stringify({
      format: secret ? format : openFormat,
      created: details.created,
      ...(secret && {
        salt: secret.salt.toString('base64'),
        iv: iv.toString('base64'),
      }),
    }) + '\n',
  )
  const text = Buffer.from(JSON.stringify(details))
  const length = Buffer.alloc(4)
  length.writeUInt32BE(text.length)
  await writeFile(path, head, { flag: 'wx', mode: 0o600 })
  const start = Buffer.concat([length, text])
  if (!secret) {
    const hash = createHash('sha256').update(head).update(start)
    await appendFile(path, start)
    await pipeline(
      createReadStream(archive),
      new Transform({
        transform(chunk, _, done) {
          hash.update(chunk)
          done(null, chunk)
        },
      }),
      createWriteStream(path, { flags: 'a' }),
    )
    return appendFile(path, hash.digest())
  }
  const cipher = createCipheriv('aes-256-gcm', secret.key, iv)
  cipher.setAAD(head)
  await appendFile(path, cipher.update(start))
  await pipeline(
    createReadStream(archive),
    cipher,
    createWriteStream(path, { flags: 'a' }),
  )
  await appendFile(path, cipher.getAuthTag())
}
async function readHead(path: string) {
  const file = await open(path, 'r')
  try {
    const start = Buffer.alloc(1000)
    const { bytesRead } = await file.read(start, 0, start.length, 0)
    const end = start.subarray(0, bytesRead).indexOf('\n')
    const head = end < 0 ? null : start.subarray(0, end + 1)
    let value: any
    try {
      value = JSON.parse(String(head))
    } catch {
      value = null
    }
    if (!head || !String(value?.format).startsWith('kloud-backup-'))
      throw new Error('This is not a backup of Kloud')
    if (![format, openFormat].includes(value.format))
      throw new Error('This backup comes from a newer Kloud. Update this one.')
    return {
      head: Buffer.from(head),
      encrypted: value.format === format,
      salt: Buffer.from(value.salt ?? '', 'base64'),
      iv: Buffer.from(value.iv ?? '', 'base64'),
    }
  } finally {
    await file.close()
  }
}
export const isEncrypted = async (path: string) =>
  (await readHead(path)).encrypted
/** Writes the PostgreSQL archive to `archive`, and returns the details. */
export async function unseal(
  path: string,
  archive: string,
  key: Buffer | ((salt: Buffer) => Promise<Buffer>) | null,
): Promise<BackupDetails> {
  const { head, salt, iv, encrypted } = await readHead(path)
  if (encrypted && !key) throw new Error('This backup needs its recovery code')
  const end = encrypted ? 16 : 32
  const { size } = await stat(path)
  if (size < head.length + 4 + end)
    throw new Error('This backup is not complete')
  const tag = Buffer.alloc(end)
  const file = await open(path, 'r')
  await file.read(tag, 0, end, size - end).finally(() => file.close())
  const hash = createHash('sha256').update(head)
  let content: Transform
  if (encrypted) {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      typeof key === 'function' ? await key(salt) : key!,
      iv,
    )
    decipher.setAAD(head)
    decipher.setAuthTag(tag)
    content = decipher
  } else content = new PassThrough().on('data', (chunk) => hash.update(chunk))
  let start = Buffer.alloc(0)
  let text: string | undefined
  const split = new Transform({
    transform(chunk: Buffer, _, done) {
      if (text !== undefined) return done(null, chunk)
      start = Buffer.concat([start, chunk])
      // With a wrong code this number is random, so it gets a limit.
      const length = start.length >= 4 ? start.readUInt32BE(0) : 0
      if (length > 8 * 1024 * 1024) return done(new Error('damaged'))
      if (start.length < 4 || start.length < 4 + length) return done()
      text = String(start.subarray(4, 4 + length))
      done(null, start.subarray(4 + length))
    },
  })
  try {
    await pipeline(
      createReadStream(path, { start: head.length, end: size - end - 1 }),
      content,
      split,
      createWriteStream(archive, { flags: 'wx', mode: 0o600 }),
    )
    if (!encrypted && !hash.digest().equals(tag)) throw new Error('damaged')
    return JSON.parse(text!)
  } catch (error) {
    await rm(archive, { force: true })
    if ((error as NodeJS.ErrnoException).code === 'ENOSPC') throw error
    throw new Error(
      encrypted
        ? 'The recovery code does not fit this backup, or the file is damaged'
        : 'This backup is damaged',
    )
  }
}

/** Runs a PostgreSQL tool. The password goes around its command line. */
function tool(name: string, args: string[], url: URL, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(name, args, {
      signal,
      stdio: ['ignore', 'ignore', 'pipe'],
      env: {
        PATH: process.env.PATH,
        PGHOST: decodeURIComponent(url.hostname),
        PGPORT: url.port || '5432',
        PGUSER: decodeURIComponent(url.username),
        PGPASSWORD: decodeURIComponent(url.password),
        PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
        PGSSLMODE: url.searchParams.get('sslmode') ?? 'prefer',
      },
    })
    let errors = ''
    child.stderr.on('data', (chunk) => (errors = (errors + chunk).slice(-2000)))
    child.on('error', (error: NodeJS.ErrnoException) =>
      reject(
        error.code === 'ENOENT'
          ? new Error(`${name} is missing. Use the official image of Kloud.`)
          : error,
      ),
    )
    child.on('close', (code) =>
      code === 0
        ? resolve()
        : reject(new Error(errors.trim() || `${name} did not work`)),
    )
  })
}
export async function withDatabase<T>(
  url: URL,
  action: (db: pg.Client) => Promise<T>,
) {
  const db = new pg.Client({ connectionString: url.href })
  // Without this, a lost connection would end the whole process.
  db.on('error', () => undefined)
  await db.connect()
  try {
    return await action(db)
  } finally {
    await db.end().catch(() => undefined)
  }
}
const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`
async function countRows(db: pg.Client) {
  const tables = (
    await db.query(
      "SELECT schemaname AS schema,tablename AS name FROM pg_tables WHERE schemaname NOT LIKE 'pg\\_%' AND schemaname<>'information_schema' AND NOT tablename=ANY($1) ORDER BY 1,2",
      [left],
    )
  ).rows
  const rows: Record<string, number> = {}
  for (const { schema, name } of tables)
    rows[`${schema}.${name}`] = Number(
      (
        await db.query(
          `SELECT count(*) AS n FROM ${quoted(schema)}.${quoted(name)}`,
        )
      ).rows[0].n,
    )
  return rows
}
/** Saves the database, and counts its rows at exactly the same moment. */
export const dump = (url: URL, archive: string, signal?: AbortSignal) =>
  withDatabase(url, async (db) => {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const { snapshot } = (
      await db.query('SELECT pg_export_snapshot() AS snapshot')
    ).rows[0]
    const rows = await countRows(db)
    const schema = Number(
      (await db.query('SELECT max(version) AS version FROM migrations')).rows[0]
        .version,
    )
    await tool(
      'pg_dump',
      [
        '--format=custom',
        '--no-owner',
        '--no-acl',
        `--snapshot=${snapshot}`,
        ...left.map((name) => `--exclude-table-data=*.${name}`),
        `--file=${archive}`,
      ],
      url,
      signal,
    )
    return { rows, schema }
  })
export const databaseUrl = (url: URL, name: string) => {
  const other = new URL(url)
  other.pathname = `/${name}`
  // Tests choose a schema here, which does not exist in a new database.
  other.searchParams.delete('options')
  return other
}
/** Restores into a new database, and proves that every row came back. */
export async function restoreInto(
  url: URL,
  name: string,
  archive: string,
  details: BackupDetails,
  signal?: AbortSignal,
) {
  const target = databaseUrl(url, name)
  await withDatabase(url, (db) =>
    db.query(`CREATE DATABASE ${quoted(name)} TEMPLATE template0`),
  )
  await tool(
    'pg_restore',
    ['--no-owner', '--no-acl', '--exit-on-error', `--dbname=${name}`, archive],
    target,
    signal,
  )
  const rows = await withDatabase(target, countRows)
  for (const table of new Set([
    ...Object.keys(rows),
    ...Object.keys(details.rows),
  ]))
    if (rows[table] !== details.rows[table])
      throw new Error(
        `The table ${table} has ${rows[table] ?? 'no'} rows after a restore instead of ${details.rows[table] ?? 'none'}`,
      )
}
export const dropDatabase = (url: URL, name: string) =>
  withDatabase(url, (db) =>
    db.query(`DROP DATABASE IF EXISTS ${quoted(name)} WITH (FORCE)`),
  )
/** Restores a backup into a temporary database, to know that it works. */
export async function proveRestore(
  url: URL,
  path: string,
  key: Buffer | null,
  signal?: AbortSignal,
) {
  const archive = `${path}.check`
  const name = `kloud_check_${randomUUID().replaceAll('-', '')}`
  try {
    const details = await unseal(path, archive, key)
    for (const key of keyNames)
      if (details.keys[key] !== (process.env[key] || undefined))
        throw new Error(`The backup does not have the right ${key}`)
    await restoreInto(url, name, archive, details, signal)
    return details
  } finally {
    await rm(archive, { force: true })
    await dropDatabase(url, name).catch((error) =>
      console.error('Could not remove a test database:', error.message),
    )
  }
}
