import { createHash, randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { siteLimits, sitePathSchema, type SiteFile } from '@kloud/protocol'
import { requireUser, type Env } from './auth.js'
import { pool } from './db.js'
import { permissionTransaction } from './permissions.js'
import { demandService } from './service-permissions.js'

type Database = Pick<PoolClient, 'query'>
const base = '/projects/:project/services/:service/files'
// Rollbacks use the image kept on the server, so older uploads can be dropped.
const keptReleases = 10

export async function migrateSites(db: Database) {
  if (
    (await db.query('SELECT version FROM migrations WHERE version=33')).rowCount
  )
    return
  // Contents are stored once per service. Working files can change freely, while
  // a release keeps the exact list that a saved configuration refers to.
  await db.query(`
    CREATE TABLE site_blobs (
      project text NOT NULL, service text NOT NULL, sha256 text NOT NULL,
      size integer NOT NULL, content bytea NOT NULL,
      PRIMARY KEY(project,service,sha256),
      FOREIGN KEY(project,service) REFERENCES services(project_slug,slug) ON DELETE CASCADE
    );
    ALTER TABLE site_blobs ALTER COLUMN content SET STORAGE EXTERNAL;
    CREATE TABLE site_files (
      project text NOT NULL, service text NOT NULL, path text NOT NULL,
      sha256 text NOT NULL, updated timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(project,service,path),
      FOREIGN KEY(project,service,sha256) REFERENCES site_blobs ON DELETE CASCADE
    );
    CREATE TABLE site_releases (
      id uuid PRIMARY KEY, project text NOT NULL, service text NOT NULL,
      digest text NOT NULL, manifest jsonb NOT NULL,
      created timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY(project,service) REFERENCES services(project_slug,slug) ON DELETE CASCADE
    );
    CREATE INDEX site_releases_service ON site_releases(project,service,created);
    INSERT INTO migrations(version) VALUES(33);
  `)
}

/** Drop contents that neither the working files nor a kept release refer to. */
async function prune(db: Database, project: string, service: string) {
  await db.query(
    `DELETE FROM site_blobs WHERE project=$1 AND service=$2 AND sha256 NOT IN (
      SELECT sha256 FROM site_files WHERE project=$1 AND service=$2
      UNION SELECT item->>'sha256' FROM site_releases r, jsonb_array_elements(r.manifest) item
        WHERE r.project=$1 AND r.service=$2)`,
    [project, service],
  )
}
async function lock(db: Database, project: string, service: string) {
  const row = (
    await db.query(
      'SELECT type FROM services WHERE project_slug=$1 AND slug=$2 FOR UPDATE',
      [project, service],
    )
  ).rows[0]
  if (!row) throw new HTTPException(404, { message: 'Service not found' })
  if (row.type === 'compose')
    throw new HTTPException(400, {
      message: 'Site files can only be uploaded to an application service.',
    })
}

export async function requireSiteRelease(
  db: Database,
  project: string,
  service: string,
  release: string,
) {
  const row = (
    await db.query(
      'SELECT digest,manifest FROM site_releases WHERE id=$1 AND project=$2 AND service=$3',
      [release, project, service],
    )
  ).rows[0]
  if (!row)
    throw new HTTPException(400, {
      message:
        'These uploaded files are no longer stored. Publish the current files again.',
    })
  return row as { digest: string; manifest: SiteFile[] }
}

/** Called only for a run already claimed by the requesting connector. */
export async function siteBlob(
  project: string,
  service: string,
  release: string,
  sha256: string,
) {
  const row = (
    await pool.query(
      `SELECT b.content FROM site_blobs b JOIN site_releases r ON r.project=b.project AND r.service=b.service
      WHERE r.id=$1 AND b.project=$2 AND b.service=$3 AND b.sha256=$4
        AND r.manifest @> jsonb_build_array(jsonb_build_object('sha256',$4::text))`,
      [release, project, service, sha256],
    )
  ).rows[0]
  if (!row) throw new HTTPException(404)
  return row.content as Buffer
}

export const sites = new Hono<Env>()
sites.use(`${base}/*`, requireUser)
sites.use(base, requireUser)
sites.get(base, async (c) => {
  const { project, service } = c.req.param()
  await demandService(c.get('user'), project, 'read', service)
  const files = (
    await pool.query(
      `SELECT f.path,f.sha256,b.size,f.updated FROM site_files f JOIN site_blobs b USING(project,service,sha256)
      WHERE f.project=$1 AND f.service=$2 ORDER BY f.path`,
      [project, service],
    )
  ).rows
  return c.json({ files, limits: siteLimits })
})
sites.put(`${base}/content`, async (c) => {
  const { project, service } = c.req.param()
  const path = sitePathSchema.parse(c.req.query('path'))
  const content = Buffer.from(await c.req.arrayBuffer())
  if (content.length > siteLimits.fileBytes)
    throw new HTTPException(413, { message: 'A file can be up to 25 MiB.' })
  const sha256 = createHash('sha256').update(content).digest('hex')
  await permissionTransaction(c.get('user'), async (db, actor) => {
    await demandService(actor, project, 'deploy', service, db)
    await lock(db, project, service)
    const totals = (
      await db.query(
        `SELECT count(*)::int AS files,COALESCE(sum(b.size),0)::bigint AS bytes FROM site_files f JOIN site_blobs b USING(project,service,sha256)
        WHERE f.project=$1 AND f.service=$2 AND f.path<>$3`,
        [project, service, path],
      )
    ).rows[0]
    if (
      totals.files + 1 > siteLimits.files ||
      Number(totals.bytes) + content.length > siteLimits.totalBytes
    )
      throw new HTTPException(413, {
        message: `A site can hold up to ${siteLimits.files} files and 250 MiB.`,
      })
    await db.query(
      'INSERT INTO site_blobs(project,service,sha256,size,content) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
      [project, service, sha256, content.length, content],
    )
    await db.query(
      `INSERT INTO site_files(project,service,path,sha256) VALUES($1,$2,$3,$4)
      ON CONFLICT(project,service,path) DO UPDATE SET sha256=EXCLUDED.sha256,updated=now()`,
      [project, service, path, sha256],
    )
  })
  return c.json({ path, sha256, size: content.length })
})
sites.post(`${base}/delete`, async (c) => {
  const { project, service } = c.req.param()
  const body = z
    .object({
      paths: z.array(sitePathSchema).max(siteLimits.files).optional(),
      all: z.literal(true).optional(),
    })
    .strict()
    .refine((value) => !!value.all !== !!value.paths?.length)
    .parse(await c.req.json())
  const removed = await permissionTransaction(
    c.get('user'),
    async (db, actor) => {
      await demandService(actor, project, 'deploy', service, db)
      await lock(db, project, service)
      const result = await db.query(
        'DELETE FROM site_files WHERE project=$1 AND service=$2 AND ($3 OR path=ANY($4::text[]))',
        [project, service, !!body.all, body.paths ?? []],
      )
      await prune(db, project, service)
      return result.rowCount
    },
  )
  return c.json({ removed })
})
sites.post(`${base}/release`, async (c) => {
  const { project, service } = c.req.param()
  const result = await permissionTransaction(
    c.get('user'),
    async (db, actor) => {
      await demandService(actor, project, 'deploy', service, db)
      await lock(db, project, service)
      const manifest = (
        await db.query(
          `SELECT f.path,f.sha256,b.size FROM site_files f JOIN site_blobs b USING(project,service,sha256)
          WHERE f.project=$1 AND f.service=$2 ORDER BY f.path COLLATE "C"`,
          [project, service],
        )
      ).rows as SiteFile[]
      if (!manifest.some((file) => file.path === 'index.html'))
        throw new HTTPException(400, {
          message: 'Upload an index.html at the top level of the site first.',
        })
      const paths = new Set(manifest.map((file) => file.path))
      for (const { path } of manifest) {
        const parts = path.split('/')
        for (let i = 1; i < parts.length; i++)
          if (paths.has(parts.slice(0, i).join('/')))
            throw new HTTPException(400, {
              message: `“${parts.slice(0, i).join('/')}” is both a file and a folder. Remove one of them.`,
            })
      }
      const digest = createHash('sha256')
        .update(
          JSON.stringify(manifest.map(({ path, sha256 }) => [path, sha256])),
        )
        .digest('hex')
      // Publishing identical files again reuses the release.
      const same = (
        await db.query(
          'SELECT id FROM site_releases WHERE project=$1 AND service=$2 AND digest=$3',
          [project, service, digest],
        )
      ).rows[0]
      const id = same?.id ?? randomUUID()
      if (same)
        await db.query('UPDATE site_releases SET created=now() WHERE id=$1', [
          id,
        ])
      else
        await db.query(
          'INSERT INTO site_releases(id,project,service,digest,manifest) VALUES($1,$2,$3,$4,$5)',
          [id, project, service, digest, JSON.stringify(manifest)],
        )
      await db.query(
        `DELETE FROM site_releases WHERE project=$1 AND service=$2 AND id NOT IN (
          SELECT id FROM site_releases WHERE project=$1 AND service=$2 ORDER BY created DESC LIMIT $3)`,
        [project, service, keptReleases],
      )
      await prune(db, project, service)
      return { id, files: manifest.length }
    },
  )
  return c.json(result, 201)
})
