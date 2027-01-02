/** Backups of Kloud itself, made every day and proven by restoring them. */
import { randomBytes, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { storageEndpointAllowed } from '@kloud/protocol/mesh'
import {
  fileChecksum,
  s3Transfer,
  type S3Destination,
} from '@kloud/protocol/s3'
import { requireUser, type Env, type User } from './auth.js'
import { partBytes } from './database-files.js'
import { rawPool } from './db.js'
import {
  deriveKey,
  dump,
  keyNames,
  newRecoveryCode,
  proveRestore,
  readRecoveryCode,
  seal as sealFile,
  settingNames,
} from './kloud-backup-file.js'
import { currentOrganization } from './organization-context.js'
import { seal, unseal } from './platform-secrets.js'
import { nextBackupRun } from './recovery-schedule.js'

type Database = Pick<PoolClient, 'query'>
export async function migrateKloudBackup(db: Database) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=48')).rowCount)
    return
  await db.query(`
    CREATE TABLE kloud_backup_settings (
      id integer PRIMARY KEY CHECK(id=1),
      enabled boolean NOT NULL, salt bytea NOT NULL, encrypted_key text NOT NULL,
      time text NOT NULL, timezone text NOT NULL, keep integer NOT NULL,
      servers jsonb NOT NULL, encrypted_s3 text,
      changed timestamptz NOT NULL DEFAULT now(), next_run timestamptz NOT NULL
    );
    CREATE TABLE kloud_backups (
      id uuid PRIMARY KEY, name text NOT NULL, state text NOT NULL CHECK(state IN ('running','complete','failed')),
      created timestamptz NOT NULL DEFAULT now(), finished timestamptz,
      size bigint, checksum text, error text, rows bigint, kept boolean NOT NULL DEFAULT true
    );
    CREATE TABLE kloud_backup_copies (
      backup uuid NOT NULL REFERENCES kloud_backups ON DELETE CASCADE,
      place text NOT NULL, name text NOT NULL,
      state text NOT NULL CHECK(state IN ('waiting','sending','complete','failed')),
      started timestamptz, error text, PRIMARY KEY(backup,place)
    );
    INSERT INTO migrations(version) VALUES(48);
  `)
}

export async function migrateOpenBackups(db: Database) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=52')).rowCount)
    return
  await db.query(`
    -- Without a key, backups are not encrypted.
    ALTER TABLE kloud_backup_settings ALTER salt DROP NOT NULL, ALTER encrypted_key DROP NOT NULL,
      ADD CHECK((salt IS NULL)=(encrypted_key IS NULL));
    ALTER TABLE kloud_backups ADD COLUMN encrypted boolean NOT NULL DEFAULT true;
    INSERT INTO migrations(version) VALUES(52);
  `)
}

const directory = () =>
  process.env.KLOUD_BACKUP_DIRECTORY ?? '/var/lib/kloud-backups'
const fileOf = (name: string) => join(directory(), name)
const databaseUrl = () => new URL(process.env.DATABASE_URL!)
interface Settings {
  enabled: boolean
  salt: Buffer | null
  encrypted_key: string | null
  time: string
  timezone: string
  keep: number
  servers: string[]
  encrypted_s3: string | null
  changed: Date
  next_run: Date
}
const settings = async () =>
  (await rawPool.query('SELECT * FROM kloud_backup_settings WHERE id=1'))
    .rows[0] as Settings | undefined
const nextRun = (time: string, timezone: string) => {
  const [hour, minute] = time.split(':').map(Number)
  return nextBackupRun(`${minute} ${hour} * * *`, timezone)
}
const messageOf = (error: unknown) =>
  (error instanceof Error ? error.message : 'The backup did not work').slice(
    0,
    1000,
  )

let working: Promise<void> | undefined
/** Makes a backup, restores it to see if it works, and sends out the copies. */
export function startBackup() {
  working ??= make()
    .catch((error) =>
      console.error('Backup of Kloud failed:', messageOf(error)),
    )
    .finally(() => (working = undefined))
  return working
}
/** Why there is no fresh backup, or null. Without a plan there is nothing to do. */
export async function backUpNow() {
  if (!(await settings())?.enabled) return null
  await working
  await startBackup()
  const last = (
    await rawPool.query(
      'SELECT state,error FROM kloud_backups ORDER BY created DESC LIMIT 1',
    )
  ).rows[0]
  return last?.state === 'complete'
    ? null
    : ((last?.error as string) ?? 'The backup did not work')
}
async function make() {
  const plan = await settings()
  if (!plan) return
  const id = randomUUID()
  const created = new Date()
  const name = `kloud-${created.toISOString().slice(0, 19).replace(/[T:]/g, '-')}.backup`
  await rawPool.query(
    'INSERT INTO kloud_backups(id,name,state,encrypted) VALUES($1,$2,$3,$4)',
    [id, name, 'running', !!plan.encrypted_key],
  )
  const path = fileOf(name)
  const archive = `${path}.dump`
  const signal = AbortSignal.timeout(2 * 60 * 60 * 1000)
  try {
    await mkdir(directory(), { recursive: true, mode: 0o700 })
    const key = plan.encrypted_key
      ? Buffer.from(unseal(plan.encrypted_key), 'base64')
      : null
    const content = await dump(databaseUrl(), archive, signal)
    const pick = <T extends string>(names: readonly T[]) =>
      Object.fromEntries(
        names.flatMap((item) =>
          process.env[item] ? [[item, process.env[item]]] : [],
        ),
      ) as Partial<Record<T, string>>
    await sealFile(
      archive,
      path,
      {
        created: created.toISOString(),
        ...content,
        keys: pick(keyNames),
        settings: pick(settingNames),
      },
      key && { key, salt: plan.salt! },
    )
    await rm(archive, { force: true })
    await proveRestore(databaseUrl(), path, key, signal)
    await rawPool.query(
      "UPDATE kloud_backups SET state='complete',finished=now(),size=$2,checksum=$3,rows=$4 WHERE id=$1",
      [
        id,
        (await stat(path)).size,
        await fileChecksum(path),
        Object.values(content.rows).reduce((sum, n) => sum + n, 0),
      ],
    )
  } catch (error) {
    await rm(path, { force: true })
    await rawPool.query(
      "UPDATE kloud_backups SET state='failed',finished=now(),kept=false,error=$2 WHERE id=$1",
      [id, messageOf(error)],
    )
    return
  } finally {
    await rm(archive, { force: true })
  }
  await rawPool.query(
    "INSERT INTO kloud_backup_copies(backup,place,name,state) SELECT $1,c.id::text,c.name,'waiting' FROM connectors c WHERE c.id::text=ANY($2) AND NOT c.revoked",
    [id, plan.servers],
  )
  if (plan.encrypted_s3)
    await sendToS3(id, name, unseal(plan.encrypted_s3), plan.keep)
  // The oldest go only now that there is a new one that works.
  const old = (
    await rawPool.query(
      "UPDATE kloud_backups SET kept=false WHERE id IN (SELECT id FROM kloud_backups WHERE state='complete' AND kept ORDER BY created DESC OFFSET $1) RETURNING name",
      [plan.keep],
    )
  ).rows
  for (const item of old) await rm(fileOf(item.name), { force: true })
  await rawPool.query(
    "DELETE FROM kloud_backups WHERE created<now()-interval '90 days' AND NOT kept",
  )
}
const s3Key = (config: S3Destination, name: string) =>
  `${config.prefix.replace(/^\/+|\/+$/g, '')}/kloud-itself/${name}`.replace(
    /^\//,
    '',
  )
async function sendToS3(
  id: string,
  name: string,
  config: S3Destination,
  keep: number,
) {
  await rawPool.query(
    "INSERT INTO kloud_backup_copies(backup,place,name,state,started) VALUES($1,'s3','S3 storage','sending',now())",
    [id],
  )
  const signal = AbortSignal.timeout(60 * 60 * 1000)
  const back = `${fileOf(name)}.s3`
  let error: string | null = null
  try {
    await s3Transfer(config, 'PUT', s3Key(config, name), fileOf(name), signal)
    // Only what comes back again is a backup.
    await s3Transfer(config, 'GET', s3Key(config, name), back, signal)
    if ((await fileChecksum(back)) !== (await fileChecksum(fileOf(name))))
      throw new Error('The S3 storage returned a different file')
    const old = (
      await rawPool.query(
        "SELECT b.id,b.name FROM kloud_backup_copies c JOIN kloud_backups b ON b.id=c.backup WHERE c.place='s3' AND c.state='complete' ORDER BY b.created DESC OFFSET $1",
        [keep - 1],
      )
    ).rows
    for (const item of old) {
      await s3Transfer(
        config,
        'DELETE',
        s3Key(config, item.name),
        undefined,
        signal,
      )
      await rawPool.query(
        "DELETE FROM kloud_backup_copies WHERE backup=$1 AND place='s3'",
        [item.id],
      )
    }
  } catch (e) {
    error = messageOf(e)
  } finally {
    await rm(back, { force: true })
  }
  await rawPool.query(
    "UPDATE kloud_backup_copies SET state=$2,error=$3 WHERE backup=$1 AND place='s3'",
    [id, error ? 'failed' : 'complete', error],
  )
}

/** Runs every minute. */
export async function checkSchedule() {
  await rawPool.query(
    "UPDATE kloud_backup_copies SET state='waiting' WHERE state='sending' AND place<>'s3' AND started<now()-interval '1 hour'",
  )
  const due = (
    await rawPool.query(
      'SELECT time,timezone FROM kloud_backup_settings WHERE enabled AND next_run<=now()',
    )
  ).rows[0]
  if (!due || working) return
  await rawPool.query('UPDATE kloud_backup_settings SET next_run=$1', [
    nextRun(due.time, due.timezone),
  ])
  await startBackup()
}
/** What was running when Kloud stopped never finished. */
export async function recoverBackups() {
  await rawPool.query(
    "UPDATE kloud_backups SET state='failed',finished=now(),kept=false,error='Kloud was restarted while this backup was being made' WHERE state='running'",
  )
  await rawPool.query(
    "UPDATE kloud_backup_copies SET state='failed',error='Kloud was restarted while this copy was sent' WHERE state='sending' AND place='s3'",
  )
  const known = new Set(
    (await rawPool.query('SELECT name FROM kloud_backups WHERE kept')).rows.map(
      (row) => row.name,
    ),
  )
  for (const name of await readdir(directory()).catch(() => []))
    if (/^kloud-[\d-]+\.backup(\.\w+)?$/.test(name) && !known.has(name))
      // After a restore, older files are unknown but still worth keeping.
      if (!name.endsWith('.backup')) await rm(fileOf(name), { force: true })
}

/** The next copy that a server should keep, or null. */
export async function copyFor(connector: string) {
  if (currentOrganization() && currentOrganization()!.slug !== 'default')
    return null
  const row = (
    await rawPool.query(
      `UPDATE kloud_backup_copies SET state='sending',started=now() WHERE (backup,place) IN (
        SELECT k.backup,k.place FROM kloud_backup_copies k JOIN kloud_backups b ON b.id=k.backup JOIN connectors c ON c.id::text=k.place
        WHERE k.place=$1 AND k.state='waiting' AND b.kept AND 'kloud-backup-v1'=ANY(c.capabilities)
        ORDER BY b.created DESC LIMIT 1) RETURNING backup`,
      [connector],
    )
  ).rows[0]
  if (!row) return null
  const backup = (
    await rawPool.query(
      'SELECT id,name,size::float8 AS size,checksum,(SELECT keep FROM kloud_backup_settings) AS keep FROM kloud_backups WHERE id=$1',
      [row.backup],
    )
  ).rows[0]
  return {
    ...backup,
    kind: 'keep-kloud-backup',
    credentials: {},
    parts: Math.ceil(backup.size / partBytes),
  }
}
const sending = async (id: string, connector: string) =>
  (
    await rawPool.query(
      "SELECT b.name FROM kloud_backup_copies c JOIN kloud_backups b ON b.id=c.backup WHERE c.backup=$1 AND c.place=$2 AND c.state='sending'",
      [id, connector],
    )
  ).rows[0]?.name as string | undefined
export async function copyPart(id: string, connector: string, part: number) {
  const name = await sending(id, connector)
  if (!name) return null
  const file = await open(fileOf(name), 'r')
  try {
    const content = Buffer.alloc(partBytes)
    const { bytesRead } = await file.read(
      content,
      0,
      partBytes,
      part * partBytes,
    )
    return content.subarray(0, bytesRead)
  } finally {
    await file.close()
  }
}
/** False when this is not about a copy of Kloud's own backup. */
export async function finishCopy(
  id: string,
  connector: string,
  body: { state: string; log: string },
) {
  if (!(await sending(id, connector))) return false
  const good = body.state === 'succeeded'
  await rawPool.query(
    'UPDATE kloud_backup_copies SET state=$3,error=$4 WHERE backup=$1 AND place=$2',
    [
      id,
      connector,
      good ? 'complete' : 'failed',
      good ? null : body.log.slice(0, 1000) || 'The server could not keep it',
    ],
  )
  return true
}

/** What is wrong with the backups of Kloud, in words for Home. */
export async function backupProblem() {
  const plan = await settings()
  if (!plan?.enabled)
    return {
      level: 'warning' as const,
      title: 'Kloud itself is not backed up',
      detail:
        'If this server is lost, so are your projects, domains and saved passwords.',
      since: null,
    }
  const last = (
    await rawPool.query(
      "SELECT state,error,finished FROM kloud_backups WHERE state<>'running' ORDER BY created DESC LIMIT 1",
    )
  ).rows[0]
  if (last?.state === 'failed')
    return {
      level: 'problem' as const,
      title: 'The last backup of Kloud did not work',
      detail: last.error as string,
      since: last.finished as Date,
    }
  const good = (
    await rawPool.query(
      "SELECT id,finished,finished<now()-interval '26 hours' AS late FROM kloud_backups WHERE state='complete' ORDER BY created DESC LIMIT 1",
    )
  ).rows[0]
  if (good ? good.late : Date.now() - plan.changed.getTime() > 26 * 3600 * 1000)
    return {
      level: 'problem' as const,
      title: 'The backup of Kloud is late',
      detail: 'There is no working backup from the last day.',
      since: (good?.finished ?? plan.changed) as Date,
    }
  const copy =
    good &&
    (
      await rawPool.query(
        "SELECT c.name,c.state,c.error FROM kloud_backup_copies c JOIN kloud_backups b ON b.id=c.backup WHERE c.backup=$1 AND (c.state='failed' OR c.state<>'complete' AND b.finished<now()-interval '6 hours') LIMIT 1",
        [good.id],
      )
    ).rows[0]
  return copy
    ? {
        level: 'warning' as const,
        title: `${copy.name} has no copy of the last Kloud backup`,
        detail:
          copy.error ??
          'It did not fetch the copy. Check that the server is connected.',
        since: good.finished as Date,
      }
    : null
}

/** Only for the people who run the whole installation. */
export function demandOperator(user: User) {
  const slug = currentOrganization()?.slug ?? 'default'
  if (!user.admin || slug !== 'default')
    throw new HTTPException(403, {
      message: 'Only an administrator of Kloud can do this',
    })
}
export const isOperator = (user: User) =>
  user.admin && (currentOrganization()?.slug ?? 'default') === 'default'

const s3Body = z
  .object({
    endpoint: z.string().url().refine(storageEndpointAllowed, 'Use HTTPS'),
    region: z.string().min(1).max(100),
    bucket: z.string().min(1).max(100),
    prefix: z.string().max(300).default(''),
    accessKey: z.string().min(1).max(500),
    secretKey: z.string().min(1).max(500),
  })
  .strict()
const body = z
  .object({
    enabled: z.boolean(),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    timezone: z.string().min(1).max(100),
    keep: z.number().int().min(1).max(365),
    servers: z.array(z.string().uuid()).max(20),
    /** Left out to keep the one that is saved, null to stop using it. */
    s3: s3Body.nullable().optional(),
    /** A new one. Older backups keep needing the code they were made with. */
    code: z.string().max(100).optional(),
    /** Left out to keep it as it is. Turning it on needs a new code. */
    encrypted: z.boolean().optional(),
  })
  .strict()

export const kloudBackup = new Hono<Env>()
kloudBackup.use('/kloud-backup', requireUser)
kloudBackup.use('/kloud-backup/*', requireUser)
kloudBackup.get('/kloud-backup', async (c) => {
  demandOperator(c.get('user'))
  const plan = await settings()
  const s3 = plan?.encrypted_s3 ? unseal(plan.encrypted_s3) : null
  return c.json({
    settings: plan
      ? {
          enabled: plan.enabled,
          encrypted: !!plan.encrypted_key,
          time: plan.time,
          timezone: plan.timezone,
          keep: plan.keep,
          servers: plan.servers,
          s3: s3 && { endpoint: s3.endpoint, bucket: s3.bucket },
          next_run: plan.next_run,
        }
      : null,
    problem: plan ? await backupProblem() : null,
    servers: (
      await rawPool.query(
        "SELECT id,name,'kloud-backup-v1'=ANY(capabilities) AS ready FROM connectors WHERE NOT revoked ORDER BY name",
      )
    ).rows,
    backups: (
      await rawPool.query(
        `SELECT b.id,b.name,b.state,b.created,b.finished,b.size::float8 AS size,b.error,b.rows::float8 AS rows,b.kept,b.encrypted,
          COALESCE((SELECT jsonb_agg(jsonb_build_object('name',c.name,'state',c.state,'error',c.error) ORDER BY c.name) FROM kloud_backup_copies c WHERE c.backup=b.id),'[]') AS copies
         FROM kloud_backups b WHERE b.kept OR b.created>now()-interval '14 days' ORDER BY b.created DESC LIMIT 60`,
      )
    ).rows,
  })
})
kloudBackup.get('/kloud-backup/s3', async (c) => {
  demandOperator(c.get('user'))
  const plan = await settings()
  if (!plan?.encrypted_s3) throw new HTTPException(404)
  c.header('Cache-Control', 'no-store')
  return c.json(unseal(plan.encrypted_s3))
})
kloudBackup.post('/kloud-backup/code', async (c) => {
  demandOperator(c.get('user'))
  // Shown once. Kloud only saves it after the person typed it back.
  return c.json({ code: newRecoveryCode() })
})
kloudBackup.put('/kloud-backup', async (c) => {
  demandOperator(c.get('user'))
  const value = body.parse(await c.req.json())
  const old = await settings()
  const code = value.code === undefined ? null : readRecoveryCode(value.code)
  if (value.code !== undefined && !code)
    throw new HTTPException(400, {
      message: 'This is not the recovery code. Copy all eight groups.',
    })
  const encrypted = value.encrypted ?? (!old || !!old.encrypted_key)
  if (!encrypted && code)
    throw new HTTPException(400, {
      message: 'A recovery code is only for encrypted backups',
    })
  if (encrypted && !code && !old?.encrypted_key)
    throw new HTTPException(400, { message: 'Save the recovery code first' })
  let next: Date
  try {
    next = nextRun(value.timezone ? value.time : '', value.timezone)
  } catch {
    throw new HTTPException(400, { message: 'This time zone is unknown' })
  }
  const ready = (
    await rawPool.query(
      "SELECT id FROM connectors WHERE id=ANY($1::uuid[]) AND NOT revoked AND 'kloud-backup-v1'=ANY(capabilities)",
      [value.servers],
    )
  ).rowCount
  if (ready !== new Set(value.servers).size)
    throw new HTTPException(409, {
      message: 'Update the connector on this server first',
    })
  let salt = encrypted ? (old?.salt ?? null) : null
  let key = encrypted ? (old?.encrypted_key ?? null) : null
  if (code) {
    salt = randomBytes(16)
    key = seal((await deriveKey(code, salt)).toString('base64'))
  }
  const changed = !old || encrypted !== !!old.encrypted_key
  const s3 =
    value.s3 === undefined
      ? (old?.encrypted_s3 ?? null)
      : value.s3 && seal({ kind: 's3', ...value.s3 })
  await rawPool.query(
    `INSERT INTO kloud_backup_settings(id,enabled,salt,encrypted_key,time,timezone,keep,servers,encrypted_s3,next_run)
     VALUES(1,$1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT(id) DO UPDATE SET enabled=$1,salt=$2,encrypted_key=$3,time=$4,timezone=$5,keep=$6,servers=$7,encrypted_s3=$8,next_run=$9,changed=now()`,
    [
      value.enabled,
      salt,
      key,
      value.time,
      value.timezone,
      value.keep,
      JSON.stringify(value.servers),
      s3,
      next,
    ],
  )
  // The first one right away, so that a mistake shows now and not tonight.
  if (value.enabled && (code || changed || value.s3)) void startBackup()
  return c.json({ saved: true })
})
kloudBackup.post('/kloud-backup/run', async (c) => {
  demandOperator(c.get('user'))
  if (!(await settings()))
    throw new HTTPException(409, { message: 'Set up the backups first' })
  void startBackup()
  return c.json({ started: true }, 202)
})
kloudBackup.get('/kloud-backup/:id/file', async (c) => {
  demandOperator(c.get('user'))
  const row = (
    await rawPool.query(
      "SELECT name FROM kloud_backups WHERE id=$1 AND state='complete' AND kept",
      [z.string().uuid().parse(c.req.param('id'))],
    )
  ).rows[0]
  const found = row && (await stat(fileOf(row.name)).catch(() => null))
  if (!found)
    throw new HTTPException(404, { message: 'This backup no longer exists' })
  c.header('Content-Type', 'application/octet-stream')
  c.header('Content-Length', String(found.size))
  c.header('Content-Disposition', `attachment; filename="${row.name}"`)
  return c.body(
    Readable.toWeb(createReadStream(fileOf(row.name))) as ReadableStream,
  )
})
