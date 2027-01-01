import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import type { PoolClient } from 'pg'
import { slug } from '@kloud/protocol'
import { platformConfigSchema } from '@kloud/protocol/platform'
import { appState, type AppState, type Container } from './app-state.js'
import { requireUser, type Env, type User } from './auth.js'
import { pool } from './db.js'
import { inventoryQuery } from './dashboard.js'
import {
  demandServer,
  hasServer,
  permissionTransaction,
  visibleContainer,
} from './permissions.js'
import { unseal } from './platform-secrets.js'
import {
  databaseEngines,
  databaseUpdate,
  type DatabaseEngine,
} from '@kloud/protocol/databases'
import { createBody, createDatabase } from './recovery.js'
import { currentOrganization } from './organization-context.js'
import { findOrganization } from './organizations.js'
import { serviceAccess } from './service-permissions.js'
import { serverStorage, volumesOf } from './usage-limits.js'
import { createProject, memberSpaces } from './spaces.js'

export async function migrateApps(db: PoolClient) {
  if (
    (await db.query('SELECT version FROM migrations WHERE version=40')).rowCount
  )
    return
  await db.query(`
    -- Holds one app that was created without a project.
    ALTER TABLE projects ADD COLUMN standalone boolean NOT NULL DEFAULT false;
    CREATE TABLE memory_samples (
      connector_id uuid NOT NULL REFERENCES connectors ON DELETE CASCADE,
      project text NOT NULL REFERENCES projects ON DELETE CASCADE,
      application text NOT NULL, at timestamptz NOT NULL, bytes bigint NOT NULL,
      PRIMARY KEY(connector_id,project,application,at)
    );
    INSERT INTO migrations(version) VALUES(40);
  `)
}

/** What an app is made from, without exposing its configuration. */
function describe(encrypted: string | null, type: string) {
  if (!encrypted)
    return {
      kind: type === 'compose' ? 'Compose' : 'Not set up yet',
      ports: [],
    }
  const config = platformConfigSchema.parse(unseal(encrypted))
  const { source } = config
  const kinds = {
    compose: 'Compose',
    dockerfile: 'Dockerfile',
    static: 'Static site',
  }
  return {
    kind:
      source.type === 'image'
        ? 'Docker image'
        : source.type === 'github'
          ? `${kinds[source.config.kind]} from Git`
          : kinds[source.type],
    ports: source.type === 'compose' ? [] : config.runtime.ports,
  }
}

export const apps = new Hono<Env>()
apps.use('/apps', requireUser)
apps.use('/activity', requireUser)

async function visibleProjects(user: Env['Variables']['user']) {
  return (
    await pool.query(
      `SELECT p.slug,p.name,p.standalone,p.space,($1::boolean OR m.role='admin') IS TRUE AS can_manage FROM projects p
       LEFT JOIN memberships m ON m.project_slug=p.slug AND m.user_id=$2
       WHERE $1::boolean OR m.user_id IS NOT NULL ORDER BY p.standalone,p.name`,
      [hasServer(user, 'projects.manage'), user.id],
    )
  ).rows as {
    slug: string
    name: string
    standalone: boolean
    space: string | null
    can_manage: boolean
  }[]
}

export async function listApps(user: User) {
  const projects = await visibleProjects(user)
  const slugs = projects.map((project) => project.slug)
  const everything = hasServer(user, 'projects.manage')
  const rows = (sql: string, values: unknown[]) =>
    pool.query(sql, values).then((result) => result.rows)
  const storage = await serverStorage(pool)
  const [
    services,
    containers,
    domains,
    listeners,
    samples,
    databases,
    databaseContainers,
  ] = await Promise.all([
    rows(
      `SELECT s.project_slug AS project,s.slug,s.name,s.type,s.tag,s.memory_warning::float8 AS memory_warning,revision.encrypted_config,revision.server,
          COALESCE(run.status,build.status) AS deployment,COALESCE(run.created,build.created) AS deployed
         FROM services s
         LEFT JOIN LATERAL (SELECT v.encrypted_config,c.name AS server FROM service_revisions v JOIN connectors c ON c.id=v.connector_id
           WHERE v.project=s.project_slug AND v.service=s.slug ORDER BY v.revision_number DESC LIMIT 1) revision ON true
         LEFT JOIN LATERAL (SELECT r.status,r.created FROM service_runs r JOIN service_revisions v ON v.id=r.revision
           WHERE v.project=s.project_slug AND v.service=s.slug ORDER BY r.receipt_order DESC LIMIT 1) run ON true
         LEFT JOIN LATERAL (SELECT b.status,b.created FROM deployment_builds b JOIN deployments d ON d.id=b.deployment_id
           WHERE d.project=s.project_slug AND d.application=s.slug ORDER BY b.receipt_order DESC LIMIT 1) build ON true
         WHERE s.project_slug=ANY($1) ORDER BY s.name,s.slug`,
      [slugs],
    ),
    rows(
      `SELECT * FROM (${inventoryQuery}) inventory WHERE project=ANY($1) AND application IS NOT NULL AND ${visibleContainer}`,
      [slugs, everything, user.id],
    ) as Promise<Container[]>,
    rows(
      `SELECT project,service,config->>'hostname' AS hostname,(config->>'https')::boolean AS https,config->>'path' AS path
         FROM service_domains WHERE project=ANY($1) ORDER BY hostname,path`,
      [slugs],
    ),
    rows(
      `SELECT project,service,(config->>'port')::int AS port FROM service_listeners
         WHERE project=ANY($1) AND (config->>'enabled')::boolean AND config->>'bind_address' NOT IN ('127.0.0.1','::1') ORDER BY port`,
      [slugs],
    ),
    rows(
      `SELECT project,application,at,sum(bytes)::float8 AS bytes FROM memory_samples
         WHERE project=ANY($1) AND at>now()-interval '1 hour' GROUP BY project,application,at ORDER BY at`,
      [slugs],
    ),
    rows(
      `SELECT r.id,r.project,r.slug,r.name,r.tag,r.memory_warning::float8 AS memory_warning,r.engine,r.version,r.state,h.name AS server FROM database_resources r JOIN connectors h ON h.id=r.connector_id
         WHERE r.project=ANY($1) AND ($2::boolean OR EXISTS(SELECT 1 FROM memberships m WHERE m.user_id=$3 AND m.project_slug=r.project AND m.role='admin')
           OR EXISTS(SELECT 1 FROM database_grants g WHERE g.user_id=$3 AND g.project=r.project AND (g.resource IS NULL OR g.resource=r.id)))
         ORDER BY r.name`,
      [slugs, everything, user.id],
    ),
    // Who may see a database may see what it uses.
    rows(
      `SELECT * FROM (${inventoryQuery}) inventory WHERE project=ANY($1) AND data->>'name' ~ '^kloud-[a-z]+-[0-9a-f-]{36}$'`,
      [slugs],
    ) as Promise<Container[]>,
  ])
  const access = new Map(
    await Promise.all(
      projects.map(
        async (project) =>
          [project.slug, await serviceAccess(user, project.slug)] as const,
      ),
    ),
  )
  const list = services
    .filter((row) => access.get(row.project)!.allows('read', row.slug))
    .map((row) => {
      const mine = containers.filter(
        (item) => item.project === row.project && item.application === row.slug,
      )
      const belongs = (item: { project: string; service: string }) =>
        item.project === row.project && item.service === row.slug
      const { kind, ports } = describe(row.encrypted_config, row.type)
      const limits = mine.map((item) => item.data.memoryLimit)
      const live = mine.filter(
        (item) => !item.stale && item.data.state === 'running',
      )
      return {
        type: 'service' as const,
        project: row.project,
        slug: row.slug,
        name: row.name,
        tag: row.tag as string | null,
        kind,
        state: appState(row.deployment, mine),
        deployment: row.deployment,
        deployed: row.deployed,
        addresses: [
          ...domains
            .filter((item) => belongs(item))
            .map((item) => ({
              label: item.hostname + (item.path === '/' ? '' : item.path),
              url: `${item.https ? 'https' : 'http'}://${item.hostname}${item.path}`,
            })),
          ...new Set([
            ...listeners
              .filter((item) => belongs(item))
              .map((item) => Number(item.port)),
            ...ports.map((port) => port.host),
          ]),
        ].map((item) =>
          typeof item === 'number'
            ? { label: `Port ${item}`, url: null }
            : item,
        ),
        servers: mine.length
          ? [...new Set(mine.map((item) => item.connector_name))]
          : row.server
            ? [row.server]
            : [],
        memory: live.length
          ? live.reduce((sum, item) => sum + (item.data.memory ?? 0), 0)
          : null,
        memory_limit:
          limits.length && limits.every(Boolean)
            ? limits.reduce<number>((sum, value) => sum + value!, 0)
            : null,
        memory_warning: row.memory_warning as number | null,
        volumes: volumesOf(mine, storage),
        cpu: live.length
          ? live.reduce((sum, item) => sum + (item.data.cpu ?? 0), 0)
          : null,
        trend: samples
          .filter(
            (item) =>
              item.project === row.project && item.application === row.slug,
          )
          .map((item) => item.bytes),
        can_deploy: access.get(row.project)!.allows('deploy', row.slug),
      }
    })
  const states: Record<string, AppState> = {
    ready: 'running',
    stopped: 'stopped',
    pending: 'deploying',
  }
  return {
    /** The space that belongs to this installation instead of to a friend. */
    own_name: (await findOrganization(currentOrganization()?.slug ?? 'default'))
      .name,
    can_create_project: hasServer(user, 'projects.create'),
    spaces: (await memberSpaces(pool, user)).map(({ id, name }) => ({
      id,
      name,
    })),
    projects: projects.map((project) => ({
      ...project,
      can_create: access.get(project.slug)!.allows('create'),
    })),
    apps: [
      ...list,
      ...databases.map((row) => {
        const mine = databaseContainers.filter(
          (item) => item.data.name === `kloud-${row.engine}-${row.id}`,
        )
        const live = mine.find(
          (item) => !item.stale && item.data.state === 'running',
        )
        return {
          type: 'database' as const,
          id: row.id as string,
          project: row.project,
          slug: row.slug,
          name: row.name,
          tag: row.tag as string | null,
          kind: databaseEngines[row.engine as DatabaseEngine].label,
          version: row.version as string,
          /** A newer version that it can run with the same data. */
          update: databaseUpdate(row.engine, row.version),
          state: states[row.state] ?? 'failed',
          deployment: null,
          deployed: null,
          addresses: [],
          servers: [row.server],
          memory: live?.data.memory ?? null,
          memory_limit: mine[0]?.data.memoryLimit ?? null,
          memory_warning: row.memory_warning as number | null,
          volumes: volumesOf(mine, storage),
          cpu: live?.data.cpu ?? null,
          trend: samples
            .filter(
              (item) =>
                item.project === row.project &&
                item.application === mine[0]?.application,
            )
            .map((item) => item.bytes as number),
          can_deploy: false,
        }
      }),
    ],
  }
}
apps.get('/apps', async (c) => c.json(await listApps(c.get('user'))))

/** Creates one app or database without making a project for it first. */
apps.post('/apps', async (c) => {
  const space = z.string().uuid().optional()
  const body = z
    .union([
      z
        .object({
          slug,
          name: z.string().trim().min(1).max(100),
          type: z.enum(['application', 'compose']),
          space,
        })
        .strict(),
      createBody.extend({ type: z.literal('database'), space }).strict(),
    ])
    .parse(await c.req.json())
  const result = await permissionTransaction(
    c.get('user'),
    async (db, actor) => {
      const project = await createProject(db, actor, {
        slug: body.slug,
        name: body.name,
        space: body.space,
        standalone: true,
      })
      // Whoever creates a project manages it, including its databases.
      if (body.type === 'database') {
        const { type: _, space: _space, ...database } = body
        const made = await createDatabase(db, actor, project, database)
        return { project, database: made.resource, job: made.id }
      }
      await db.query(
        "INSERT INTO services(project_slug,slug,name,description,type) VALUES($1,$2,$3,'',$4)",
        [project, body.slug, body.name, body.type],
      )
      return { project }
    },
  )
  return c.json({ ...result, slug: body.slug }, 201)
})

/** Where a new app can run, before there is a project that could be asked. */
apps.get('/apps/hosts', async (c) => {
  const user = c.get('user')
  const space = z.string().uuid().optional().parse(c.req.query('space'))
  let servers: string[] | null = null
  if (space) {
    const mine = (await memberSpaces(pool, user)).find(
      (item) => item.id === space,
    )
    if (!mine) throw new HTTPException(404, { message: 'Space not found' })
    servers = mine.limits.servers
  } else demandServer(user, 'projects.create')
  return c.json(
    (
      await pool.query(
        `SELECT id,name,capabilities,public_addresses,dns_targets,(seen IS NULL OR seen<now()-interval '1 minute') AS away
         FROM connectors WHERE NOT revoked AND ($1::uuid[] IS NULL OR id=ANY($1)) ORDER BY name`,
        [servers],
      )
    ).rows,
  )
})

apps.get('/activity', async (c) => {
  const user = c.get('user')
  const projects = await visibleProjects(user)
  const slugs = projects.map((project) => project.slug)
  const rows = (
    await pool.query(
      `SELECT * FROM (
        SELECT r.id,v.project,v.service,s.name,r.status,r.created,r.started,r.finished,r.commit,r.manual,u.username AS actor
          FROM service_runs r JOIN service_revisions v ON v.id=r.revision JOIN services s ON s.project_slug=v.project AND s.slug=v.service LEFT JOIN users u ON u.id=r.requested_by
        UNION ALL
        SELECT b.id,d.project,d.application,s.name,b.status,b.created,b.started,b.finished,b.commit,false,u.username
          FROM deployment_builds b JOIN deployments d ON d.id=b.deployment_id JOIN services s ON s.project_slug=d.project AND s.slug=d.application LEFT JOIN users u ON u.id=b.requested_by
       ) activity WHERE project=ANY($1) AND ($2::boolean
         OR EXISTS(SELECT 1 FROM memberships m WHERE m.user_id=$3 AND m.project_slug=activity.project AND m.role='admin')
         OR EXISTS(SELECT 1 FROM service_grants g WHERE g.user_id=$3 AND g.project_slug=activity.project AND g.capability='read' AND (g.service IS NULL OR g.service=activity.service)))
       ORDER BY created DESC LIMIT 100`,
      [slugs, hasServer(user, 'projects.manage'), user.id],
    )
  ).rows
  return c.json(rows)
})

/** Keeps one memory value a minute for the last hour of each app. */
export async function sampleMemory(
  db: Pick<PoolClient, 'query'>,
  connector: string,
) {
  const added = await db.query(
    `INSERT INTO memory_samples(connector_id,project,application,at,bytes)
     SELECT connector_id,project,application,date_trunc('minute',now()),sum((data->>'memory')::numeric)::bigint
     FROM (${inventoryQuery}) inventory
     WHERE connector_id=$1 AND project IS NOT NULL AND application IS NOT NULL AND data->>'memory' IS NOT NULL
     GROUP BY 1,2,3 ON CONFLICT DO NOTHING RETURNING at`,
    [connector],
  )
  if (added.rowCount)
    await db.query(
      "DELETE FROM memory_samples WHERE connector_id=$1 AND at<now()-interval '1 hour'",
      [connector],
    )
}
