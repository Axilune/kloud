/** Backups on their way: to a person, from a person, and back into a database. */
import { createHash, randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import {
  databaseEngines,
  restoreProblem,
  type DatabaseEngine,
} from '@kloud/protocol/databases'
import { pool } from './db.js'
import { requireUser, type Env, type User } from './auth.js'
import { demandDatabase } from './database-permissions.js'
import { permissionTransaction } from './permissions.js'
import { demandModern, enqueue, serverDestination } from './recovery.js'
import { spaceOf } from './space-limits.js'

type Database = Pick<PoolClient, 'query'>
export const partBytes = 8 * 1024 * 1024
const gigabyte = 1024 ** 3
// Files wait in the database of Kloud, so they are not a place to keep backups.
export const largestFile = 2 * gigabyte
const uuid = z.string().uuid()

export async function migrateDatabaseFiles(db: Database) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=47')).rowCount)
    return
  await db.query(`
    ALTER TABLE database_resources DROP CONSTRAINT IF EXISTS database_resources_version_check;
    ALTER TABLE database_resources ADD COLUMN engine text NOT NULL DEFAULT 'postgres';
    ALTER TABLE database_resources ADD COLUMN items jsonb;
    ALTER TABLE database_resources ADD COLUMN items_read timestamptz;
    ALTER TABLE database_jobs DROP CONSTRAINT IF EXISTS database_jobs_kind_check;
    ALTER TABLE database_jobs ADD CONSTRAINT database_jobs_kind_check CHECK(kind IN ('create','backup','restore','import','start','stop','restart','logs','test-destination','reconcile','tables','inspect','replace','export','delete-archive'));
    ALTER TABLE backup_destinations ADD COLUMN built_in boolean NOT NULL DEFAULT false;
    CREATE UNIQUE INDEX backup_destinations_built_in ON backup_destinations(project,connector_id) WHERE built_in;
    CREATE TABLE database_transfers (
      id uuid PRIMARY KEY, resource uuid NOT NULL REFERENCES database_resources ON DELETE CASCADE,
      actor uuid REFERENCES users ON DELETE CASCADE,
      direction text NOT NULL CHECK(direction IN ('upload','download')),
      name text NOT NULL, size bigint NOT NULL, checksum text,
      ready boolean NOT NULL DEFAULT false, created timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE database_transfer_parts (
      transfer uuid NOT NULL REFERENCES database_transfers ON DELETE CASCADE,
      part integer NOT NULL, content bytea NOT NULL,
      PRIMARY KEY(transfer,part)
    );
    ALTER TABLE database_transfer_parts ALTER COLUMN content SET STORAGE EXTERNAL;
    INSERT INTO migrations(version) VALUES(47);
  `)
}

export const removeOldFiles = (db: Database) =>
  db.query(
    "DELETE FROM database_transfers WHERE created<now()-interval '24 hours'",
  )
/** Makes room for one file, which is removed after a day. */
async function reserveFile(
  db: Database,
  project: string,
  id: string,
  user: User,
  direction: 'upload' | 'download',
  name: string,
  size: number,
) {
  await removeOldFiles(db)
  if (size > largestFile)
    throw new HTTPException(413, {
      message:
        'This file is larger than 2 GB, which is the most that fits through the dashboard. Use an S3 storage for it.',
    })
  const space = await spaceOf(db, project)
  const room = space && !space.limits.trusted ? 2 * gigabyte : 8 * gigabyte
  // One at a time, so that two uploads cannot both take the last room.
  await db.query("SELECT pg_advisory_xact_lock(hashtext('database-transfers'))")
  const used = Number(
    (
      await db.query(
        'SELECT COALESCE(sum(t.size),0) AS bytes FROM database_transfers t JOIN database_resources r ON r.id=t.resource JOIN projects p ON p.slug=r.project WHERE p.space IS NOT DISTINCT FROM $1',
        [space?.id ?? null],
      )
    ).rows[0].bytes,
  )
  if (used + size > room)
    throw new HTTPException(409, {
      message:
        'Too many backup files are waiting. They are removed after a day, so try again later.',
    })
  const transfer = randomUUID()
  await db.query(
    'INSERT INTO database_transfers(id,resource,actor,direction,name,size) VALUES($1,$2,$3,$4,$5,$6)',
    [transfer, id, user.id, direction, name, size],
  )
  return transfer
}
/** Adds the next part. Repeating one that already arrived changes nothing. */
export async function addPart(
  db: Database,
  transfer: string,
  part: number,
  content: Buffer,
) {
  const row = (
    await db.query(
      'SELECT size,ready FROM database_transfers WHERE id=$1 FOR UPDATE',
      [transfer],
    )
  ).rows[0]
  if (!row) throw new HTTPException(404)
  if (row.ready) throw new HTTPException(409, { message: 'Already complete' })
  const size = Number(row.size)
  const expected = Math.min(partBytes, size - part * partBytes)
  if (expected <= 0 || content.length !== expected)
    throw new HTTPException(400, {
      message: 'This part does not belong to the file',
    })
  await db.query(
    'INSERT INTO database_transfer_parts(transfer,part,content) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
    [transfer, part, content],
  )
}
/** Checks that everything arrived, and returns the checksum of the file. */
export async function finish(db: Database, transfer: string) {
  const row = (
    await db.query(
      'SELECT size FROM database_transfers WHERE id=$1 FOR UPDATE',
      [transfer],
    )
  ).rows[0]
  if (!row) throw new HTTPException(404)
  const hash = createHash('sha256')
  const parts = Math.ceil(Number(row.size) / partBytes)
  for (let part = 0; part < parts; part++) {
    const content = await readPart(db, transfer, part)
    if (!content)
      throw new HTTPException(409, { message: 'A part of the file is missing' })
    hash.update(content)
  }
  const checksum = hash.digest('hex')
  await db.query(
    'UPDATE database_transfers SET ready=true,checksum=$2 WHERE id=$1',
    [transfer, checksum],
  )
  return checksum
}
export async function readPart(db: Database, transfer: string, part: number) {
  const row = (
    await db.query(
      'SELECT content FROM database_transfer_parts WHERE transfer=$1 AND part=$2',
      [transfer, part],
    )
  ).rows[0]
  return row?.content as Buffer | undefined
}

const sourceBody = z.union([
  z.object({ archive: uuid }),
  z.object({ transfer: uuid }),
])
/** What a restore reads from, after checking that this person may use it. */
async function demandSource(
  db: Database,
  user: User,
  project: string,
  id: string,
  source: z.infer<typeof sourceBody>,
) {
  const target = (
    await db.query(
      'SELECT engine,version,connector_id FROM database_resources WHERE id=$1',
      [id],
    )
  ).rows[0] as {
    engine: DatabaseEngine
    version: string
    connector_id: string
  }
  if ('transfer' in source) {
    const file = (
      await db.query(
        "SELECT 1 FROM database_transfers WHERE id=$1 AND resource=$2 AND actor=$3 AND direction='upload' AND ready",
        [source.transfer, id, user.id],
      )
    ).rowCount
    if (!file)
      throw new HTTPException(404, {
        message: 'Upload the file again. Kloud only keeps it for a day.',
      })
    return { transfer: source.transfer }
  }
  const archive = await archiveOf(db, project, source.archive)
  await demandDatabase(user, project, 'restore', archive.resource, db)
  if (
    archive.metadata.kind === 'disk' &&
    archive.connector_id !== target.connector_id
  )
    throw new HTTPException(409, {
      message:
        'This backup is on another server. Download it and upload it here, or keep backups in an S3 storage.',
    })
  const problem = restoreProblem(
    target.engine,
    {
      engine: archive.engine,
      version: archive.metadata.sourceVersion,
      format: archive.metadata.rdb,
      native: archive.metadata.native,
    },
    target.version,
  )
  if (problem) throw new HTTPException(409, { message: problem })
  return { archive: source.archive, source: archive.resource }
}
async function archiveOf(db: Database, project: string, id: string) {
  const row = (
    await db.query(
      "SELECT a.id,a.resource,a.metadata,a.created,d.connector_id,r.engine,r.slug FROM database_archives a JOIN database_resources r ON r.id=a.resource JOIN backup_destinations d ON d.id=a.destination WHERE a.id=$1 AND r.project=$2 AND a.state='complete'",
      [id, project],
    )
  ).rows[0]
  if (!row)
    throw new HTTPException(404, { message: 'This backup no longer exists' })
  return row
}

export const databaseFiles = new Hono<Env>()
const base = '/projects/:project/databases/:id'
databaseFiles.use(`${base}/*`, requireUser)

databaseFiles.post(`${base}/tables`, async (c) => {
  const { project } = c.req.param(),
    id = uuid.parse(c.req.param('id'))
  const job = await permissionTransaction(c.get('user'), async (db, user) => {
    await demandDatabase(user, project, 'backup', id, db)
    await demandModern(db, id)
    // Several people who look at the same list only need one answer.
    const waiting = (
      await db.query(
        "SELECT id FROM database_jobs WHERE resource=$1 AND kind='tables' AND state='queued'",
        [id],
      )
    ).rows[0]
    return waiting?.id ?? enqueue(db, user, id, 'tables', randomUUID())
  })
  return c.json({ id: job }, 202)
})

databaseFiles.post(`${base}/uploads`, async (c) => {
  const { project } = c.req.param(),
    id = uuid.parse(c.req.param('id'))
  const body = z
    .object({
      name: z.string().min(1).max(200),
      size: z.number().int().positive(),
    })
    .strict()
    .parse(await c.req.json())
  const transfer = await permissionTransaction(
    c.get('user'),
    async (db, user) => {
      await demandDatabase(user, project, 'restore', id, db)
      await demandModern(db, id)
      return reserveFile(db, project, id, user, 'upload', body.name, body.size)
    },
  )
  return c.json({ id: transfer, part_bytes: partBytes }, 201)
})
async function demandOwnUpload(
  db: Database,
  user: User,
  project: string,
  id: string,
  transfer: string,
) {
  await demandDatabase(user, project, 'restore', id, db)
  if (
    !(
      await db.query(
        "SELECT 1 FROM database_transfers WHERE id=$1 AND resource=$2 AND actor=$3 AND direction='upload'",
        [transfer, id, user.id],
      )
    ).rowCount
  )
    throw new HTTPException(404)
}
databaseFiles.put(`${base}/uploads/:transfer/parts/:part`, async (c) => {
  const { project } = c.req.param(),
    id = uuid.parse(c.req.param('id')),
    transfer = uuid.parse(c.req.param('transfer')),
    part = z.coerce.number().int().min(0).parse(c.req.param('part'))
  const content = Buffer.from(await c.req.arrayBuffer())
  await permissionTransaction(c.get('user'), async (db, user) => {
    await demandOwnUpload(db, user, project, id, transfer)
    await addPart(db, transfer, part, content)
  })
  return c.json({ saved: true })
})
databaseFiles.post(`${base}/uploads/:transfer/complete`, async (c) => {
  const { project } = c.req.param(),
    id = uuid.parse(c.req.param('id')),
    transfer = uuid.parse(c.req.param('transfer'))
  await permissionTransaction(c.get('user'), async (db, user) => {
    await demandOwnUpload(db, user, project, id, transfer)
    await finish(db, transfer)
  })
  return c.json({ complete: true })
})

databaseFiles.post(`${base}/inspections`, async (c) => {
  const { project } = c.req.param(),
    id = uuid.parse(c.req.param('id'))
  const body = sourceBody.parse(await c.req.json())
  const job = await permissionTransaction(c.get('user'), async (db, user) => {
    await demandDatabase(user, project, 'restore', id, db)
    await demandModern(db, id)
    return enqueue(
      db,
      user,
      id,
      'inspect',
      randomUUID(),
      await demandSource(db, user, project, id, body),
    )
  })
  return c.json({ id: job }, 202)
})
databaseFiles.get(`${base}/inspections/:job`, async (c) => {
  const { project } = c.req.param(),
    id = uuid.parse(c.req.param('id'))
  await demandDatabase(c.get('user'), project, 'restore', id)
  const row = (
    await pool.query(
      "SELECT state,log,result FROM database_jobs WHERE id=$1 AND resource=$2 AND kind='inspect' AND actor=$3",
      [uuid.parse(c.req.param('job')), id, c.get('user').id],
    )
  ).rows[0]
  if (!row) throw new HTTPException(404)
  return c.json(row)
})
databaseFiles.post(`${base}/replace`, async (c) => {
  const { project } = c.req.param(),
    id = uuid.parse(c.req.param('id'))
  const body = sourceBody
    .and(
      z.object({
        all: z.boolean(),
        confirm: z.literal(true),
        request_key: uuid,
      }),
    )
    .parse(await c.req.json())
  const job = await permissionTransaction(c.get('user'), async (db, user) => {
    await demandDatabase(user, project, 'restore', id, db)
    await demandModern(db, id)
    const { engine, connector_id } = (
      await db.query(
        'SELECT engine,connector_id FROM database_resources WHERE id=$1 FOR UPDATE',
        [id],
      )
    ).rows[0] as { engine: DatabaseEngine; connector_id: string }
    if (!body.all && !databaseEngines[engine].items)
      throw new HTTPException(400, {
        message: `${databaseEngines[engine].label} can only be restored as a whole`,
      })
    return enqueue(db, user, id, 'replace', body.request_key, {
      ...(await demandSource(db, user, project, id, body)),
      all: body.all,
      destinations: [
        {
          destination: await serverDestination(db, project, connector_id),
          maxBytes: Number.MAX_SAFE_INTEGER,
          minimumPoints: 1,
          reserveBytes: gigabyte,
          keep: 3,
        },
      ],
    })
  })
  return c.json({ id: job }, 202)
})

databaseFiles.post(`${base}/archives/:archive/download`, async (c) => {
  const { project } = c.req.param(),
    id = uuid.parse(c.req.param('id')),
    wanted = uuid.parse(c.req.param('archive'))
  const result = await permissionTransaction(
    c.get('user'),
    async (db, user) => {
      await demandDatabase(user, project, 'restore', id, db)
      await demandModern(db, id)
      const archive = await archiveOf(db, project, wanted)
      if (archive.resource !== id) throw new HTTPException(404)
      const time = new Date(archive.created)
        .toISOString()
        .slice(0, 16)
        .replace(/[T:]/g, '-')
      const transfer = await reserveFile(
        db,
        project,
        id,
        user,
        'download',
        `${archive.slug}-${time}.${databaseEngines[archive.engine as DatabaseEngine].extension}`,
        archive.metadata.size,
      )
      await enqueue(db, user, id, 'export', transfer, {
        archive: wanted,
        source: id,
        transfer,
      })
      return { id: transfer }
    },
  )
  return c.json(result, 202)
})
async function ownDownload(
  user: User,
  project: string,
  id: string,
  transfer: string,
) {
  await demandDatabase(user, project, 'restore', id)
  const row = (
    await pool.query(
      "SELECT t.name,t.size::float8 AS size,t.ready,j.state,j.log FROM database_transfers t JOIN database_jobs j ON j.request_key=t.id WHERE t.id=$1 AND t.resource=$2 AND t.actor=$3 AND t.direction='download'",
      [transfer, id, user.id],
    )
  ).rows[0]
  if (!row)
    throw new HTTPException(404, {
      message: 'Start the download again. Kloud only keeps it for a day.',
    })
  return row as {
    name: string
    size: number
    ready: boolean
    state: string
    log: string
  }
}
databaseFiles.get(`${base}/downloads/:transfer`, async (c) => {
  const { project } = c.req.param()
  const row = await ownDownload(
    c.get('user'),
    project,
    uuid.parse(c.req.param('id')),
    uuid.parse(c.req.param('transfer')),
  )
  return c.json({
    ready: row.ready,
    error: ['failed', 'cancelled'].includes(row.state)
      ? row.log || 'The server could not read this backup'
      : null,
  })
})
databaseFiles.get(`${base}/downloads/:transfer/file`, async (c) => {
  const { project } = c.req.param(),
    transfer = uuid.parse(c.req.param('transfer'))
  const row = await ownDownload(
    c.get('user'),
    project,
    uuid.parse(c.req.param('id')),
    transfer,
  )
  if (!row.ready)
    throw new HTTPException(409, { message: 'This file is not ready yet' })
  c.header('Content-Type', 'application/octet-stream')
  c.header('Content-Length', String(row.size))
  // Made from a slug, a date and a fixed ending, so it needs no escaping.
  c.header('Content-Disposition', `attachment; filename="${row.name}"`)
  const parts = Math.ceil(row.size / partBytes)
  let part = 0
  return c.body(
    new ReadableStream({
      async pull(controller) {
        if (part >= parts) return controller.close()
        const content = await readPart(pool, transfer, part++)
        if (!content) return controller.error(new Error('Part is missing'))
        controller.enqueue(new Uint8Array(content))
      },
    }),
  )
})
databaseFiles.delete(`${base}/archives/:archive`, async (c) => {
  const { project } = c.req.param(),
    id = uuid.parse(c.req.param('id')),
    wanted = uuid.parse(c.req.param('archive'))
  const job = await permissionTransaction(c.get('user'), async (db, user) => {
    await demandDatabase(user, project, 'backup', id, db)
    await demandModern(db, id)
    const archive = await archiveOf(db, project, wanted)
    if (archive.resource !== id) throw new HTTPException(404)
    return enqueue(db, user, id, 'delete-archive', randomUUID(), {
      archive: wanted,
      source: id,
    })
  })
  return c.json({ id: job }, 202)
})
