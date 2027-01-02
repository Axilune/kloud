/**
 * Gives an app or database another project, in the same space or another one.
 * Its containers keep running. What a server calls them stays the same too, so
 * storage, routes and history still belong to it afterwards.
 */
import { runningVariables } from './variable-types.js'
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { databaseEngines, type DatabaseEngine } from '@kloud/protocol/databases'
import type { Move } from '@kloud/protocol/move'
import type { PlatformConfig } from '@kloud/protocol/platform'
import type { Guest } from '@kloud/protocol/spaces'
import { requireUser, type Env, type User } from './auth.js'
import { connectorRpc } from './connector-rpc.js'
import { pool } from './db.js'
import {
  hasServer,
  permissionTransaction,
  projectAccess,
} from './permissions.js'
import { seal, unseal } from './platform-secrets.js'
import { memoryOf } from './recovery.js'
import { startedNames } from './runtime-names.js'
import {
  demandConfigAllowed,
  demandHostnameAllowed,
  demandPortAllowed,
  demandRestrictions,
  demandServerAllowed,
  reserve,
  spaceOf,
} from './space-limits.js'
import {
  leaveShared,
  ownNames,
  usesVariables,
  withShared,
} from './shared-variables.js'
import { createProject } from './spaces.js'
import { moveVolumes } from './storage.js'

type Database = Pick<PoolClient, 'query'>
export async function migrateMoves(db: Database) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=50')).rowCount)
    return
  await db.query(`
    -- What servers call an app, when that is not its current project and name.
    ALTER TABLE services ADD COLUMN runtime_project text, ADD COLUMN runtime_service text,
      ADD COLUMN storage jsonb NOT NULL DEFAULT '{}';
    CREATE UNIQUE INDEX services_runtime ON services(COALESCE(runtime_project,project_slug),COALESCE(runtime_service,slug));
    ALTER TABLE database_resources ADD COLUMN runtime_project text;
    CREATE TABLE backup_destination_databases (
      destination uuid NOT NULL REFERENCES backup_destinations ON DELETE CASCADE,
      resource uuid NOT NULL REFERENCES database_resources ON DELETE CASCADE,
      PRIMARY KEY(destination,resource)
    );
    -- One app that may use a connection which the rest of its project may not.
    CREATE TABLE git_connection_apps (
      connection uuid NOT NULL REFERENCES git_connections ON DELETE CASCADE,
      project text NOT NULL, service text NOT NULL,
      repository_id text NOT NULL, repository text NOT NULL,
      once boolean NOT NULL, used timestamptz,
      granted_by uuid REFERENCES users ON DELETE SET NULL,
      created timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(connection,project,service),
      FOREIGN KEY(project,service) REFERENCES services(project_slug,slug) ON DELETE CASCADE
    );
    -- Moves that a server has not finished.
    CREATE TABLE app_moves (
      id uuid PRIMARY KEY, project text, service text, resource uuid,
      connector_id uuid NOT NULL REFERENCES connectors ON DELETE CASCADE,
      operation jsonb NOT NULL, committed boolean NOT NULL DEFAULT false,
      updated timestamptz NOT NULL DEFAULT now(),
      UNIQUE(resource), UNIQUE(project,service)
    );
    -- Everything that belongs to an app follows it in one step.
    DO $$ DECLARE item record; BEGIN
      FOR item IN SELECT conrelid::regclass AS owner,conname,pg_get_constraintdef(oid) AS definition FROM pg_constraint
        WHERE contype='f' AND confrelid IN ('services'::regclass,'site_blobs'::regclass) AND confupdtype='a'
      LOOP
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I %s ON UPDATE CASCADE',item.owner,item.conname,item.conname,item.definition);
      END LOOP;
    END $$;
    INSERT INTO migrations(version) VALUES(50);
  `)
}

const uuid = z.string().uuid()
const body = z
  .object({
    // A project, or a place of its own in a space or outside of any.
    to: z.union([
      z.object({ project: z.string().min(1).max(100) }).strict(),
      z.object({ space: uuid.nullable() }).strict(),
    ]),
    git: z.enum(['keep', 'once', 'stop']).optional(),
    confirm: z.boolean().default(false),
  })
  .strict()
type Body = z.infer<typeof body>
interface App {
  kind: 'app'
  project: string
  service: string
}
interface Stored {
  kind: 'database'
  project: string
  id: string
}
type Item = App | Stored
interface Inspection {
  containers: number
  running: number
  problems: string[]
  volumes: string[]
  memory: number
  compose: boolean
}
const none: Inspection = {
  containers: 0,
  running: 0,
  problems: [],
  volumes: [],
  memory: 0,
  compose: false,
}
/** Everything done to the records, so that it can be tried and undone. */
class Tried extends Error {
  constructor(readonly result: Awaited<ReturnType<typeof relocate>>) {
    super('Only tried')
  }
}
const isCompose = (config?: PlatformConfig) =>
  config?.source.type === 'compose' ||
  (config?.source.type === 'github' && config.source.config.kind === 'compose')
const moving = async (db: Database, item: Item) =>
  !!(
    await db.query(
      'SELECT 1 FROM app_moves WHERE (project=$1 AND service=$2) OR resource=$3',
      item.kind === 'app'
        ? [item.project, item.service, null]
        : [null, null, item.id],
    )
  ).rowCount

async function demandManaged(db: Database, actor: User, project: string) {
  const access = await projectAccess(actor, project, db as PoolClient)
  if (!access.can_manage_access)
    throw new HTTPException(403, {
      message: 'Only someone who manages both projects can move this',
    })
}
/** Where it runs now, and what it is made of. */
async function read(db: Database, item: Item) {
  if (item.kind === 'database') {
    const row = (
      await db.query(
        'SELECT id,name,slug,engine,connector_id,project,runtime_project,state FROM database_resources WHERE id=$1 AND project=$2 FOR UPDATE',
        [item.id, item.project],
      )
    ).rows[0]
    if (!row) throw new HTTPException(404, { message: 'Database not found' })
    return {
      name: row.name as string,
      slug: row.slug as string,
      connector: row.connector_id as string,
      engine: row.engine as DatabaseEngine,
      started: {
        project: (row.runtime_project ?? row.project) as string,
        service: row.slug as string,
        storage: {} as Record<string, string>,
      },
      config: undefined as PlatformConfig | undefined,
    }
  }
  const row = (
    await db.query(
      `SELECT s.name,s.slug,COALESCE(r.connector_id,v.connector_id,d.connector_id) AS connector,v.encrypted_config FROM services s
       LEFT JOIN service_release_state r ON r.project=s.project_slug AND r.service=s.slug
       LEFT JOIN LATERAL (SELECT connector_id,encrypted_config FROM service_revisions WHERE project=s.project_slug AND service=s.slug ORDER BY revision_number DESC LIMIT 1) v ON true
       LEFT JOIN deployments d ON d.project=s.project_slug AND d.application=s.slug
       WHERE s.project_slug=$1 AND s.slug=$2 FOR UPDATE OF s`,
      [item.project, item.service],
    )
  ).rows[0]
  if (!row) throw new HTTPException(404, { message: 'App not found' })
  return {
    name: row.name as string,
    slug: row.slug as string,
    connector: row.connector as string | null,
    engine: undefined,
    started: await startedNames(db, item.project, item.service),
    config: row.encrypted_config
      ? (unseal(row.encrypted_config) as PlatformConfig)
      : undefined,
  }
}
type Found = Awaited<ReturnType<typeof read>>

/** A name that the new project does not use yet. */
async function freeSlug(
  db: Database,
  table: 'services' | 'database_resources',
  project: string,
  wanted: string,
) {
  const used = new Set(
    (
      await db.query(
        `SELECT slug FROM ${table} WHERE ${table === 'services' ? 'project_slug' : 'project'}=$1`,
        [project],
      )
    ).rows.map((row) => row.slug),
  )
  let slug = wanted
  for (let n = 2; used.has(slug); n++)
    slug = `${wanted.slice(0, 90).replace(/-+$/, '')}-${n}`
  return slug
}

async function gitOf(
  db: Database,
  actor: User,
  config: PlatformConfig | undefined,
  from: string | null,
  project: string,
  to: string | null,
) {
  const source =
    config?.source.type === 'github' ? config.source.config : undefined
  if (!source?.connection_id) return { source }
  const row = (
    await db.query(
      `SELECT c.id,c.name,c.owner,c.revoked,c.provider,
        ((c.all_projects AND $2::uuid IS NULL) OR EXISTS(SELECT 1 FROM git_connection_projects g WHERE g.connection=c.id AND g.project=$3)) AS shared,
        (c.owner IS NULL OR EXISTS(SELECT 1 FROM users u WHERE u.id=c.owner AND NOT u.disabled AND (u.admin OR EXISTS(SELECT 1 FROM memberships m WHERE m.user_id=u.id AND m.project_slug=$3)))) AS present
       FROM git_connections c WHERE c.id=$1`,
      [source.connection_id, to, project],
    )
  ).rows[0]
  if (!row || row.revoked) return { source }
  return {
    source,
    connection: row as { id: string; name: string; provider: string },
    // Within a space, whoever shared it with this app still decides.
    available: row.present && (row.shared || from === to),
    can_grant: row.owner
      ? row.owner === actor.id
      : hasServer(actor, 'git.manage'),
  }
}

/** Moves the records. Everything that stands in the way is collected. */
async function relocate(
  db: PoolClient,
  actor: User,
  item: Item,
  wanted: Body,
  inspection: Inspection,
  exact?: string,
) {
  const problems: string[] = []
  const changes: string[] = []
  const check = async (action: () => Promise<unknown>, about = '') => {
    await db.query('SAVEPOINT checked')
    try {
      await action()
      await db.query('RELEASE SAVEPOINT checked')
    } catch (error) {
      if (!(error instanceof HTTPException)) throw error
      await db.query('ROLLBACK TO SAVEPOINT checked')
      // These checks speak to the person whose space it is.
      problems.push(
        about +
          error.message
            .replace(/\bYour space\b/g, 'That space')
            .replace(/\byour space\b/g, 'that space'),
      )
    }
  }
  await demandManaged(db, actor, item.project)
  // Also serializes with new domains, like every change to a route.
  await db.query('SELECT pg_advisory_xact_lock(842196)')
  const found = await read(db, item)
  const from = await spaceOf(db, item.project)
  let project: string
  if ('project' in wanted.to) {
    project = wanted.to.project
    if (project === item.project)
      throw new HTTPException(400, { message: 'It is already in this project' })
    await demandManaged(db, actor, project)
  } else {
    const old = (
      await db.query('SELECT standalone FROM projects WHERE slug=$1', [
        item.project,
      ])
    ).rows[0]
    if (old.standalone && (from?.id ?? null) === wanted.to.space)
      throw new HTTPException(400, { message: 'It is already there' })
    project = await createProject(db, actor, {
      slug: found.slug,
      name: found.name,
      space: wanted.to.space ?? undefined,
      standalone: true,
      exact,
    })
  }
  const to = await spaceOf(db, project)
  const crosses = (from?.id ?? null) !== (to?.id ?? null)
  const border = !from !== !to
  let guest: Guest | null = null
  let slug: string
  let git: Awaited<ReturnType<typeof gitOf>> = { source: undefined }

  if (item.kind === 'database') {
    const busy = await db.query(
      "SELECT 1 FROM database_jobs WHERE resource=$1 AND state IN ('queued','running','unknown') UNION ALL SELECT 1 FROM database_jobs WHERE config->>'source'=$1::text AND state IN ('queued','running')",
      [item.id],
    )
    if (busy.rowCount)
      problems.push('Wait until the current work on this database is done')
    slug = await freeSlug(db, 'database_resources', project, found.slug)
    await db.query(
      `INSERT INTO backup_destination_databases(destination,resource)
       SELECT destination,$1::uuid FROM database_archives WHERE resource=$1 AND destination IS NOT NULL AND state='complete'
       UNION SELECT (d->>'destination')::uuid,$1::uuid FROM backup_policies p,jsonb_array_elements(p.config->'destinations') d WHERE p.resource=$1
       ON CONFLICT DO NOTHING`,
      [item.id],
    )
    await db.query(
      'UPDATE database_resources SET project=$2,slug=$3,runtime_project=$4 WHERE id=$1',
      [item.id, project, slug, found.started.project],
    )
    await moveVolumes(
      db,
      { project: item.project, app: item.id },
      { project, app: item.id },
    )
    // Scheduled backups run with the rights of a person, who must be here.
    await db.query(
      "UPDATE backup_policies SET config=jsonb_set(config,'{owner}',to_jsonb($2::text)) WHERE resource=$1",
      [item.id, actor.id],
    )
    await db.query('DELETE FROM database_grants WHERE resource=$1', [item.id])
    await check(async () => {
      if (await demandServerAllowed(db, project, found.connector!))
        await demandRestrictions(db, found.connector!)
    })
    const open = (
      await db.query('SELECT port FROM database_public WHERE resource=$1', [
        item.id,
      ])
    ).rows[0]
    if (open) await check(async () => demandPortAllowed(to, open.port))
    await check(async () => {
      guest = await reserve(
        db,
        project,
        `database:${item.id}`,
        memoryOf(found.engine!),
      )
    })
    await db.query('DELETE FROM space_usage WHERE project=$1 AND name=$2', [
      item.project,
      `database:${item.id}`,
    ])
    const places = (
      await db.query(
        'SELECT DISTINCT d.name FROM backup_destination_databases k JOIN backup_destinations d ON d.id=k.destination WHERE k.resource=$1 AND NOT d.built_in ORDER BY 1',
        [item.id],
      )
    ).rows.map((row) => row.name)
    if (crosses && places.length)
      changes.push(
        `Its backups stay in ${places.join(' and ')}, and only this database can use that place from the new space.`,
      )
    changes.push(
      'Apps that stay behind lose their private connection to this database. It works again for apps in the same project.',
    )
  } else {
    const busy = await db.query(
      `SELECT 1 FROM service_runs r JOIN service_revisions v ON v.id=r.revision WHERE v.project=$1 AND v.service=$2 AND r.status IN ('queued','running')
       UNION ALL SELECT 1 FROM deployment_builds b JOIN deployments d ON d.id=b.deployment_id WHERE d.project=$1 AND d.application=$2 AND b.status IN ('queued','running')`,
      [item.project, item.service],
    )
    if (busy.rowCount)
      problems.push('Wait until the current deployment is done')
    slug = await freeSlug(db, 'services', project, found.slug)
    // Volumes of a space are named after the app, and others are not.
    const storage = { ...found.started.storage }
    if (border && found.config && !isCompose(found.config))
      for (const { source } of found.config.runtime.volumes) {
        const name =
          storage[source] ??
          (from ? `kloud-${found.started.project}_${source}` : source)
        // Only what it really uses, so nothing of anyone else comes along.
        if (inspection.volumes.includes(name)) storage[source] = name
      }
    const left = await leaveShared(db, item.project, item.service)
    await db.query(
      'UPDATE services SET project_slug=$3,slug=$4,runtime_project=$5,runtime_service=$6,storage=$7 WHERE project_slug=$1 AND slug=$2',
      [
        item.project,
        item.service,
        project,
        slug,
        found.started.project,
        found.started.service,
        storage,
      ],
    )
    const moved = [item.project, item.service, project, slug]
    await moveVolumes(
      db,
      { project: item.project, app: item.service },
      { project, app: slug },
    )
    await db.query(
      'UPDATE deployments SET project=$3,application=$4,configured_by=$5 WHERE project=$1 AND application=$2',
      [...moved, actor.id],
    )
    await db.query(
      'DELETE FROM service_grants WHERE project_slug=$1 AND service=$2',
      moved.slice(0, 2),
    )
    await db.query(
      'DELETE FROM space_usage WHERE project=$1 AND name=$2',
      moved.slice(0, 2),
    )
    await db.query(
      'DELETE FROM memory_samples WHERE project=$1 AND application=$2',
      moved.slice(0, 2),
    )
    await db.query('UPDATE metrics SET scope=$2 WHERE scope=$1', [
      `app:${item.project}/${item.service}`,
      `app:${project}/${slug}`,
    ])
    await db.query(
      'UPDATE service_listeners SET actor=$3 WHERE project=$1 AND service=$2',
      [project, slug, actor.id],
    )

    // Every saved version joins the networks of the new project, so that going
    // back to an older one does not go back to the old project.
    const before = `kloud-db-${item.project}`,
      after = `kloud-db-${project}`
    let latest: PlatformConfig | undefined
    const revisions = (
      await db.query(
        'SELECT id,encrypted_config FROM service_revisions WHERE project=$1 AND service=$2 ORDER BY revision_number',
        [project, slug],
      )
    ).rows
    for (const { id, encrypted_config } of revisions) {
      const config = unseal(encrypted_config) as PlatformConfig
      config.runtime.networks = config.runtime.networks
        .map((name) => (name === before ? after : name))
        .filter((name) => !to || name === after)
      if (config.source.type === 'compose')
        config.source.content = config.source.content.replaceAll(before, after)
      if (crosses && config.build_inputs?.registry_connection_ids?.length)
        config.build_inputs.registry_connection_ids = []
      await db.query(
        'UPDATE service_revisions SET encrypted_config=$2 WHERE id=$1',
        [id, seal(config)],
      )
      latest = config
    }
    await left.keep(project, slug)
    if (found.config) {
      const own = ownNames(found.config)
      const kept = Object.keys(left.shared.environment).filter(
        (name) => !own.has(name),
      )
      if (kept.length && usesVariables(found.config))
        changes.push(
          `It keeps a copy of ${kept.join(', ')} from its old project. Later changes there do not reach it any more.`,
        )
      found.config = withShared(found.config, left.shared)
    }
    if (found.config?.runtime.networks.includes(before))
      changes.push(
        'It loses the private connection to databases that stay behind. Move them to the same project as well, and it works again.',
      )
    if (crosses && found.config?.build_inputs?.registry_connection_ids?.length)
      changes.push(
        'Its next build cannot sign in to your image registry any more. Add one in the new space if it needs that.',
      )
    if (crosses)
      await db.query(
        'DELETE FROM registry_bindings WHERE project=$1 AND service=$2',
        [project, slug],
      )

    git = await gitOf(
      db,
      actor,
      found.config,
      from?.id ?? null,
      project,
      to?.id ?? null,
    )
    await db.query(
      'DELETE FROM git_repository_bindings WHERE project=$1 AND service=$2',
      [project, slug],
    )
    await db.query(
      'DELETE FROM git_connection_apps WHERE project=$1 AND service=$2',
      [project, slug],
    )
    if (crosses)
      await db.query(
        'DELETE FROM legacy_source_grants WHERE project=$1 AND service=$2',
        moved.slice(0, 2),
      )
    else
      await db.query(
        'UPDATE legacy_source_grants SET project=$3,service=$4 WHERE project=$1 AND service=$2',
        moved,
      )
    if (git.connection && git.source?.repository_id) {
      const repository = [
        git.connection.id,
        project,
        slug,
        git.source.repository_id,
        git.source.repository,
      ]
      const choice = git.can_grant ? (wanted.git ?? 'stop') : 'stop'
      if (git.available)
        await db.query(
          'INSERT INTO git_repository_bindings(connection,project,service,repository_id,repository) VALUES($1,$2,$3,$4,$5)',
          repository,
        )
      else if (choice !== 'stop')
        await db.query(
          'INSERT INTO git_connection_apps(connection,project,service,repository_id,repository,once,granted_by) VALUES($1,$2,$3,$4,$5,$6,$7)',
          [...repository, choice === 'once', actor.id],
        )
      if (!git.available && choice !== 'keep')
        await db.query(
          "UPDATE deployments SET config=jsonb_set(config,'{enabled}','false') WHERE project=$1 AND application=$2",
          [project, slug],
        )
    } else if (crosses && git.source && !git.source.provider_url)
      await db.query(
        "UPDATE deployments SET config=jsonb_set(config,'{enabled}','false') WHERE project=$1 AND application=$2",
        [project, slug],
      )

    if (!latest && to && found.connector)
      problems.push(
        'This app was set up with an older version. Save its settings once, then move it.',
      )
    if (latest) {
      const config = latest
      await check(() => demandConfigAllowed(db, project, config))
      await check(async () => {
        guest = await reserve(db, project, slug, {
          memory_mb: config.runtime.memoryMb,
          cpus: config.runtime.cpus,
        })
      })
    }
    for (const row of (
      await db.query(
        "SELECT connector_id,target_connector,config->>'hostname' AS hostname FROM service_domains WHERE project=$1 AND service=$2",
        [project, slug],
      )
    ).rows)
      await check(async () => {
        await demandServerAllowed(db, project, row.connector_id)
        if (row.target_connector)
          await demandServerAllowed(db, project, row.target_connector)
        await demandHostnameAllowed(db, project, row.hostname)
      }, `${row.hostname}: `)
    for (const row of (
      await db.query(
        "SELECT (config->>'port')::int AS port FROM service_listeners WHERE project=$1 AND service=$2",
        [project, slug],
      )
    ).rows)
      await check(async () => demandPortAllowed(to, row.port))
    if (isCompose(latest) && latest?.source.type === 'github' && to)
      changes.push(
        'The rules of the new space are checked against its Compose file at the next deployment.',
      )
    if (crosses)
      changes.push(
        'People who manage the new space can see and change its settings, variables and passwords.',
      )
  }

  const limits = guest as Guest | null
  if (limits?.memory_mb) {
    if (inspection.memory > limits.memory_mb * 1024 * 1024)
      problems.push(
        `It uses ${Math.ceil(inspection.memory / 1024 / 1024)} MB of memory now, and would get ${limits.memory_mb} MB. Give it more memory in its settings first.`,
      )
    changes.push(
      `It can use up to ${limits.memory_mb} MB of memory${
        limits.cpus
          ? ` and ${Number(limits.cpus.toFixed(2))} processor ${limits.cpus === 1 ? 'core' : 'cores'}`
          : ''
      } there.${
        item.kind === 'app' && !found.config?.runtime.memoryMb
          ? ' You can give it more in its settings.'
          : ''
      }`,
    )
  }
  if (border && inspection.compose)
    changes.push(
      'Its containers get new private networks, so it does not answer for a few seconds.',
    )
  changes.push(
    from?.id === to?.id
      ? 'Access that was given to single people for it ends. Who can use the new project can use it.'
      : `People of ${from ? `the space ${from.name}` : 'the old project'} can no longer open it.`,
  )
  problems.push(...inspection.problems)

  // An app on its own leaves nothing behind to manage.
  await db.query(
    `UPDATE backup_destinations d SET project=$2 WHERE project=$1 AND EXISTS(SELECT 1 FROM projects p WHERE p.slug=$1 AND p.standalone)
      AND NOT EXISTS(SELECT 1 FROM services WHERE project_slug=$1) AND NOT EXISTS(SELECT 1 FROM database_resources WHERE project=$1)
      AND NOT EXISTS(SELECT 1 FROM backup_destinations o WHERE o.project=$2 AND o.connector_id=d.connector_id AND o.built_in AND d.built_in)`,
    [item.project, project],
  )
  await db.query(
    `DELETE FROM projects p WHERE slug=$1 AND standalone AND NOT EXISTS(SELECT 1 FROM services WHERE project_slug=p.slug)
      AND NOT EXISTS(SELECT 1 FROM database_resources WHERE project=p.slug) AND NOT EXISTS(SELECT 1 FROM backup_destinations WHERE project=p.slug)`,
    [item.project],
  )
  return {
    project,
    slug,
    guest: limits,
    from: !!from,
    to: !!to,
    found,
    problems: [...new Set(problems)],
    changes,
    git:
      git.connection && !git.available
        ? {
            connection: git.connection.name,
            repository: git.source!.repository,
            can_grant: git.can_grant!,
            automatic: git.connection.provider !== 'git',
          }
        : null,
  }
}
type Relocated = Awaited<ReturnType<typeof relocate>>

const attempt = (
  user: User,
  item: Item,
  wanted: Body,
  inspection: Inspection,
) =>
  permissionTransaction(user, async (db, actor) => {
    throw new Tried(await relocate(db, actor, item, wanted, inspection))
  }).catch((error) => {
    if (error instanceof Tried) return error.result
    throw error
  })

function operation(item: Item, moved: Relocated): Omit<Move, 'action'> {
  const { found } = moved
  return {
    project: found.started.project,
    application: found.started.service,
    ...(item.kind === 'database' ? { database: item.id } : {}),
    from: { project: item.project, guest: moved.from },
    to: { project: moved.project, guest: moved.to },
    limits: moved.guest,
  }
}
const ask = (
  connector: string,
  action: Move['action'],
  move: Omit<Move, 'action'>,
) => connectorRpc(connector, { kind: 'runtime', ...move, action }, 60000)

async function inspect(item: Item, moved: Relocated): Promise<Inspection> {
  const { found } = moved
  if (!found.connector) return none
  const host = (
    await pool.query(
      'SELECT name,revoked,capabilities FROM connectors WHERE id=$1',
      [found.connector],
    )
  ).rows[0]
  const refuse = (message: string) => ({ ...none, problems: [message] })
  if (!host || host.revoked) return none
  if (!host.capabilities.includes('move-v1'))
    return refuse(`Update the connector on ${host.name} first`)
  const source = found.config?.source
  try {
    return await ask(found.connector, 'move-inspect', {
      ...operation(item, moved),
      // Without room in the space there is a problem already, so any limit.
      limits:
        moved.guest ??
        (moved.to ? { memory_mb: null, cpus: null, ports: null } : null),
      ...(moved.to && source?.type === 'compose'
        ? {
            compose: {
              content: source.content.replaceAll(
                `kloud-db-${item.project}`,
                `kloud-db-${moved.project}`,
              ),
              environment: runningVariables(found.config!),
            },
          }
        : {}),
    })
  } catch (error) {
    if (!(error instanceof HTTPException)) throw error
    return refuse(`${host.name} cannot do this right now. ${error.message}`)
  }
}

async function move(user: User, item: Item, wanted: Body) {
  // The first try finds the new place, which the server then looks at.
  const inspection = await inspect(
    item,
    await attempt(user, item, wanted, none),
  )
  const plan = await attempt(user, item, wanted, inspection)
  if (await moving(pool, item))
    plan.problems.push('The server is still finishing the last move')
  if (!wanted.confirm)
    return {
      moved: false as const,
      problems: plan.problems,
      changes: plan.changes,
      git: plan.git,
      running: inspection.running > 0,
    }
  if (plan.problems.length)
    throw new HTTPException(409, { message: plan.problems.join('. ') })

  const id = randomUUID()
  const connector = plan.found.connector
  const task = operation(item, plan)
  const remote = !!connector && inspection.containers > 0
  if (remote) {
    await pool.query(
      'INSERT INTO app_moves(id,project,service,resource,connector_id,operation) VALUES($1,$2,$3,$4,$5,$6)',
      [
        id,
        item.kind === 'app' ? item.project : null,
        item.kind === 'app' ? item.service : null,
        item.kind === 'database' ? item.id : null,
        connector,
        task,
      ],
    )
  }
  let done: Relocated
  try {
    if (remote) await ask(connector, 'move-attach', task)
    done = await permissionTransaction(user, async (db, actor) => {
      const result = await relocate(
        db,
        actor,
        item,
        wanted,
        inspection,
        'space' in wanted.to ? plan.project : undefined,
      )
      if (result.problems.length)
        throw new HTTPException(409, { message: result.problems.join('. ') })
      if (remote)
        await db.query(
          'UPDATE app_moves SET committed=true,updated=now(),project=$2,service=$3 WHERE id=$1',
          item.kind === 'app'
            ? [id, result.project, result.slug]
            : [id, null, null],
        )
      return result
    })
  } catch (error) {
    if (remote) await finish(id).catch(() => {})
    throw error
  }
  // A server that is gone for a moment hears this again every minute.
  const finished = !remote || (await finish(id).catch(() => false))
  return {
    moved: true as const,
    project: done.project,
    slug: done.slug,
    finished,
  }
}

/** Removes what is left of the old place, or of a move that did not happen. */
async function finish(id: string) {
  const row = (
    await pool.query(
      'UPDATE app_moves SET updated=now() WHERE id=$1 RETURNING connector_id,operation,committed',
      [id],
    )
  ).rows[0]
  if (!row) return true
  const task = row.operation as Omit<Move, 'action'>
  if (row.committed) await ask(row.connector_id, 'move-detach', task)
  else {
    const back = { ...task, from: task.to, to: task.from, limits: null }
    await ask(row.connector_id, 'move-attach', back)
    await ask(row.connector_id, 'move-detach', back)
  }
  await pool.query('DELETE FROM app_moves WHERE id=$1', [id])
  return true
}
export async function finishMoves() {
  const rows = (
    await pool.query(
      "SELECT id FROM app_moves WHERE server_move IS NULL AND updated<now()-interval '150 seconds' ORDER BY updated LIMIT 20",
    )
  ).rows
  for (const { id } of rows)
    await finish(id).catch((error) =>
      console.error('A move is not finished yet:', error.message),
    )
}

export const moves = new Hono<Env>()
const appPath = '/projects/:project/services/:service/move'
const databasePath = '/projects/:project/databases/:id/move'
moves.use(appPath, requireUser)
moves.use(databasePath, requireUser)
moves.post(appPath, async (c) =>
  c.json(
    await move(
      c.get('user'),
      {
        kind: 'app',
        project: c.req.param('project'),
        service: c.req.param('service'),
      },
      body.parse(await c.req.json()),
    ),
  ),
)
moves.post(databasePath, async (c) =>
  c.json(
    await move(
      c.get('user'),
      {
        kind: 'database',
        project: c.req.param('project'),
        id: uuid.parse(c.req.param('id')),
      },
      body.parse(await c.req.json()),
    ),
  ),
)

// Apps that use a connection outside of where it is shared.
moves.use('/git-exceptions', requireUser)
moves.use('/git-exceptions/*', requireUser)
const mine = `NOT c.revoked AND (c.owner=$1 OR (c.owner IS NULL AND $2::boolean))`
moves.get('/git-exceptions', async (c) =>
  c.json(
    (
      await pool.query(
        `SELECT k.connection,c.name AS connection_name,k.project,k.service,a.name,p.name AS project_name,s.name AS space,k.repository,k.once,k.used,k.created
         FROM git_connection_apps k JOIN git_connections c ON c.id=k.connection JOIN services a ON a.project_slug=k.project AND a.slug=k.service
         JOIN projects p ON p.slug=k.project LEFT JOIN spaces s ON s.id=p.space WHERE ${mine} ORDER BY c.name,a.name`,
        [c.get('user').id, hasServer(c.get('user'), 'git.manage')],
      )
    ).rows,
  ),
)
moves.delete('/git-exceptions/:connection/:project/:service', async (c) => {
  await permissionTransaction(c.get('user'), async (db, actor) => {
    const { connection, project, service } = c.req.param()
    const removed = await db.query(
      `DELETE FROM git_connection_apps k USING git_connections c WHERE c.id=k.connection AND ${mine} AND k.connection=$3 AND k.project=$4 AND k.service=$5`,
      [
        actor.id,
        hasServer(actor, 'git.manage'),
        uuid.parse(connection),
        project,
        service,
      ],
    )
    if (!removed.rowCount)
      throw new HTTPException(404, { message: 'Exception not found' })
    await db.query(
      "UPDATE deployments SET config=jsonb_set(config,'{enabled}','false') WHERE project=$1 AND application=$2 AND config->>'connection_id'=$3",
      [project, service, connection],
    )
  })
  return c.json({ removed: true })
})
