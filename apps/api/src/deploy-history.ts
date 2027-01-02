import { nameOf } from './account-names.js'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { requireUser, type Env, type User } from './auth.js'
import { commitUrl, sourceCommitUrl } from './commit-link.js'
import { pool } from './db.js'
import { cancelledLog, describeSteps, runReason } from './deploy-steps.js'
import { hasServer } from './permissions.js'
import { unseal } from './platform-secrets.js'

export async function migrateDeployMessages(db: Pick<PoolClient, 'query'>) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=57')).rowCount)
    return
  await db.query(`
    -- The first line of the commit that started a deployment.
    ALTER TABLE service_runs ADD COLUMN message text;
    INSERT INTO migrations(version) VALUES(57);
  `)
}

/** What a list can show of a commit message. */
export const firstLine = (message: string | undefined) =>
  message?.split('\n')[0]!.trim().slice(0, 200) || null

/** Every deployment that `$1` may see. `$2` is true for someone who sees all. */
const visible = () => `
  SELECT * FROM (
    SELECT r.id,'run' AS kind,v.project,v.service,s.name,p.name AS project_name,p.standalone,p.space,
      r.connector_id AS server,c.name AS server_name,
      CASE WHEN r.status='failed' AND r.log='${cancelledLog}' THEN 'cancelled' ELSE r.status END AS status,r.created,r.started,r.finished,r.commit,r.message,r.manual,${nameOf('r.requested_by')} AS actor,
      r.revision,r.artifacts IS NOT NULL AS kept,r.receipt_order
      FROM service_runs r JOIN service_revisions v ON v.id=r.revision JOIN services s ON s.project_slug=v.project AND s.slug=v.service
      JOIN projects p ON p.slug=v.project LEFT JOIN connectors c ON c.id=r.connector_id
    UNION ALL
    SELECT b.id,'build',d.project,d.application,s.name,p.name,p.standalone,p.space,
      c.id,c.name,b.status,b.created,b.started,b.finished,b.commit,NULL,false,${nameOf('b.requested_by')},NULL,false,0
      FROM deployment_builds b JOIN deployments d ON d.id=b.deployment_id JOIN services s ON s.project_slug=d.project AND s.slug=d.application
      JOIN projects p ON p.slug=d.project LEFT JOIN connectors c ON c.id::text=b.config->>'connector_id'
  ) item WHERE ($2::boolean
    OR EXISTS(SELECT 1 FROM memberships m WHERE m.user_id=$1 AND m.project_slug=item.project AND m.role='admin')
    OR EXISTS(SELECT 1 FROM memberships m JOIN service_grants g ON g.user_id=m.user_id AND g.project_slug=m.project_slug
      WHERE m.user_id=$1 AND m.project_slug=item.project AND g.capability='read' AND (g.service IS NULL OR g.service=item.service)))`

const mayDeploy = `($2::boolean
  OR EXISTS(SELECT 1 FROM memberships m WHERE m.user_id=$1 AND m.project_slug=deployment.project AND m.role='admin')
  OR EXISTS(SELECT 1 FROM memberships m JOIN service_grants g ON g.user_id=m.user_id AND g.project_slug=m.project_slug
    WHERE m.user_id=$1 AND m.project_slug=deployment.project AND g.capability='deploy' AND (g.service IS NULL OR g.service=deployment.service))) AS can_deploy`

const scope = (user: User) => [user.id, hasServer(user, 'projects.manage')]

interface Deployment {
  id: string
  kind: 'run' | 'build'
  project: string
  service: string
  status: string
  created: Date
  started: Date | null
  finished: Date | null
  revision: string | null
}

/** The steps and the log of some deployments, by their id. */
async function details(rows: Deployment[]) {
  const runs = rows.filter((row) => row.kind === 'run').map((row) => row.id)
  const builds = rows.filter((row) => row.kind === 'build').map((row) => row.id)
  const found = new Map<string, { log: string; steps: unknown[] }>()
  if (runs.length)
    for (const row of (
      await pool.query(
        `SELECT r.id,r.status,r.created,r.started,r.finished,r.log,r.steps,v.encrypted_config
         FROM service_runs r JOIN service_revisions v ON v.id=r.revision WHERE r.id=ANY($1)`,
        [runs],
      )
    ).rows)
      found.set(row.id, {
        log: row.log ?? '',
        steps: describeSteps(
          row,
          ['github', 'static'].includes(
            unseal(row.encrypted_config).source.type,
          ),
        ),
      })
  if (builds.length)
    for (const row of (
      await pool.query(
        'SELECT id,log FROM deployment_builds WHERE id=ANY($1)',
        [builds],
      )
    ).rows)
      found.set(row.id, { log: row.log ?? '', steps: [] })
  return found
}

/** Where the commit of each deployment can be read, by its id. */
async function commitUrls(
  rows: (Deployment & { commit: string | null })[],
): Promise<Map<string, string | null>> {
  const from = (kind: string) =>
    rows.filter((row) => row.commit && row.kind === kind)
  const [revisions, builds] = await Promise.all([
    pool.query(
      'SELECT id,encrypted_config FROM service_revisions WHERE id=ANY($1)',
      [[...new Set(from('run').map((row) => row.revision))]],
    ),
    pool.query('SELECT id,config FROM deployment_builds WHERE id=ANY($1)', [
      from('build').map((row) => row.id),
    ]),
  ])
  // A newer revision can use another repository than the one deployed then.
  const sources = new Map(
    revisions.rows.map((row) => [row.id, unseal(row.encrypted_config).source]),
  )
  const configs = new Map(builds.rows.map((row) => [row.id, row.config]))
  return new Map(
    rows.map((row) => [
      row.id,
      row.kind === 'run'
        ? sourceCommitUrl(sources.get(row.revision), row.commit)
        : commitUrl(configs.get(row.id), row.commit),
    ]),
  )
}

export const deployHistory = new Hono<Env>()
deployHistory.use('/deployments', requireUser)
deployHistory.use('/deployments/*', requireUser)

const results = {
  working: ['queued', 'running'],
  succeeded: ['succeeded'],
  failed: ['failed'],
}
deployHistory.get('/deployments', async (c) => {
  const query = z
    .object({
      space: z.union([z.literal('own'), z.uuid()]).optional(),
      project: z.string().max(100).optional(),
      service: z.string().max(100).optional(),
      server: z.uuid().optional(),
      result: z.enum(['working', 'succeeded', 'failed']).optional(),
      limit: z.coerce.number().int().min(1).max(1000).default(50),
    })
    .strict()
    .parse(c.req.query())
  const rows = (
    await pool.query(
      `SELECT *,${mayDeploy} FROM (${visible()}) deployment
       WHERE ($3::text IS NULL OR COALESCE(space::text,'own')=$3)
         AND ($4::text IS NULL OR project=$4) AND ($5::text IS NULL OR service=$5)
         AND ($6::uuid IS NULL OR server=$6) AND ($7::text[] IS NULL OR status=ANY($7))
       ORDER BY status IN ('queued','running') DESC,created DESC,id LIMIT $8`,
      [
        ...scope(c.get('user')),
        query.space ?? null,
        query.project ?? null,
        query.service ?? null,
        query.server ?? null,
        query.result ? results[query.result] : null,
        query.limit + 1,
      ],
    )
  ).rows
  // Only servers that something this person may see was deployed to.
  const servers = (
    await pool.query(
      `SELECT DISTINCT server AS id,server_name AS name FROM (${visible()}) deployment WHERE server IS NOT NULL ORDER BY name`,
      scope(c.get('user')),
    )
  ).rows
  const shown = rows.slice(0, query.limit)
  const urls = await commitUrls(shown)
  return c.json({
    deployments: shown.map((row) => ({
      ...row,
      commit_url: urls.get(row.id) ?? null,
    })),
    more: rows.length > query.limit,
    servers,
  })
})

/** What is being deployed, and how the newest deployment of each app ended. */
deployHistory.get('/deployments/now', async (c) => {
  const rows = (
    await pool.query(
      `SELECT *,${mayDeploy},extract(epoch FROM now()-finished)::int AS ended FROM (
         SELECT DISTINCT ON (project,service,status IN ('queued','running'),CASE WHEN status IN ('queued','running') THEN id END) *
         FROM (${visible()}) item
         WHERE (created>now()-interval '2 days' AND status<>'skipped') OR status IN ('queued','running')
         ORDER BY project,service,status IN ('queued','running'),CASE WHEN status IN ('queued','running') THEN id END,created DESC
       ) deployment
       WHERE status IN ('queued','running')
         OR (status='failed' AND finished>now()-interval '1 day')
         OR (status='succeeded' AND finished>now()-interval '20 seconds')
       ORDER BY created LIMIT 50`,
      scope(c.get('user')),
    )
  ).rows
  const working = (row: Deployment) => results.working.includes(row.status)
  const more = await details(rows.filter(working))
  return c.json(
    rows
      // A new attempt says more than the one that failed before it.
      .filter(
        (row) =>
          working(row) ||
          !rows.some(
            (other) =>
              working(other) &&
              other.project === row.project &&
              other.service === row.service,
          ),
      )
      .map((row) => ({ ...row, steps: more.get(row.id)?.steps ?? [] })),
  )
})

deployHistory.get('/deployments/:id', async (c) => {
  const id = z.uuid().parse(c.req.param('id'))
  const row = (
    await pool.query(
      `SELECT *,${mayDeploy},
        (SELECT r.id FROM service_runs r JOIN service_revisions v ON v.id=r.revision WHERE v.project=deployment.project AND v.service=deployment.service
          AND r.status='succeeded' ORDER BY r.receipt_order DESC LIMIT 1) AS live,
        (SELECT v.id FROM service_revisions v WHERE v.project=deployment.project AND v.service=deployment.service ORDER BY v.revision_number DESC LIMIT 1) AS latest
       FROM (${visible()}) deployment WHERE id=$3`,
      [...scope(c.get('user')), id],
    )
  ).rows[0]
  // The same answer for one that exists, so nobody can find out.
  if (!row)
    throw new HTTPException(404, {
      message: 'This deployment does not exist, or you cannot open it',
    })
  const more = (await details([row])).get(id)
  return c.json({
    ...row,
    commit_url: (await commitUrls([row])).get(id) ?? null,
    log: more?.log ?? '',
    steps: more?.steps ?? [],
    reason: runReason({ ...row, log: more?.log ?? '' }),
  })
})
