import {
  describeSteps,
  runCancelling,
  runReason,
  runStatus,
} from './deploy-steps.js'
import { sourceCommitUrl } from './commit-link.js'
import { safeRunLog } from './run-log.js'
import type { PoolClient } from 'pg'
import { dispatchSecrets } from './build-inputs.js'
import { validateRegistryInputs } from './registry-connections.js'
import { maskBuildInputs, preserveBuildInputs } from './build-inputs.js'
import {
  validateGitSource,
  autoDeployAvailable,
  ensureWebhook,
} from './git-connections.js'
import { withoutWatchPaths } from './watch-paths.js'
import { ensureDomainDns } from './dns.js'
import { isPublicIPv4, isPublicIPv6 } from '@kloud/protocol/addresses'
import {
  parseEnvironment,
  formatEnvironment,
  environmentChanges,
} from '@kloud/protocol/environment'
import { Hono, type Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  platformConfigSchema,
  runtimeRequestSchema,
  domainSchema,
  type PlatformConfig,
} from '@kloud/protocol/platform'
import { pool, transaction } from './db.js'
import { requireUser, currentUser, type Env, type User } from './auth.js'
import { streamSSE } from 'hono/streaming'
import {
  allowedServers,
  demandConfigAllowed,
  demandHostnameAllowed,
  demandOutsideSpace,
  demandServerAllowed,
  reserve,
  spaceOf,
  SpaceLimitError,
} from './space-limits.js'
import { demandService, serviceAccess } from './service-permissions.js'
import { permissionTransaction, projectAccess } from './permissions.js'
import { inventoryQuery } from './dashboard.js'
import { containerName, jobNames } from './runtime-names.js'
import { connectorRpc } from './connector-rpc.js'
import { seal, unseal, redact } from './platform-secrets.js'
import {
  applyVariableTypes,
  automaticArguments,
  demandVariableTypes,
  liftBuildValues,
  pruneTypes,
  restartOf,
} from './variable-types.js'
import {
  sharedChanged,
  sharedNow,
  sharedOfRun,
  withShared,
} from './shared-variables.js'
import { digest, token } from './security.js'
import { resolveRegistryInputs } from './registry-connections.js'
import { rolloutControls } from './rollout-controls.js'
import { proxyRoutes } from './tunnels.js'
import { gateBody } from '@kloud/protocol/gate'
import { gateColumn, removeGate, saveGate } from './gates.js'
import {
  demandWildcardServer,
  wildcardCertificateFor,
  wildcardCertificates,
} from './wildcards.js'
import {
  certificateBody,
  certificateDetails,
  certificateFor,
  removeCertificate,
  saveCertificate,
  sweepCertificates,
  uploadedCertificates,
} from './certificates.js'
import { registerRolloutRoutes, routesDigest } from './rollout-api.js'
import { reserveRoutePort } from './mesh.js'
import { cloudflareError, cloudflareOpen } from './cloudflare-provider.js'
import {
  publishThroughCloudflare,
  sweepCloudflare,
} from './cloudflare-tunnels.js'
import { latestCommit, resolveGitSource } from './git-connections.js'
import { requireSiteRelease, siteBlob } from './sites.js'

// These sources need a connector release that advertises static-v1.
const needsNewConnector = (source: PlatformConfig['source']) =>
  source.type === 'static' ||
  (source.type === 'github' &&
    (source.config.kind === 'static' ||
      !!source.config.dockerfile ||
      !!source.config.provider_url?.startsWith('ssh:') ||
      source.config.repository.split('/').length > 2))

/** An older connector does not know that an app can have its own command. */
function demandCommand(config: PlatformConfig, capabilities: string[]) {
  if (config.runtime.command && !capabilities.includes('s3-v1'))
    throw new HTTPException(409, {
      message: 'Update the connector on this server first',
    })
}

async function requireSingleQueuedHost(
  db: Pick<import('pg').PoolClient, 'query'>,
  project: string,
  service: string,
  connector: string,
) {
  const other = await db.query(
    `SELECT 1 FROM service_runs r JOIN service_revisions v ON v.id=r.revision WHERE v.project=$1 AND v.service=$2 AND r.status IN ('queued','running') AND r.connector_id<>$3
    UNION ALL SELECT 1 FROM deployment_builds b JOIN deployments d ON d.id=b.deployment_id WHERE d.project=$1 AND d.application=$2 AND b.status IN ('queued','running') AND b.config->>'connector_id'<>$3::text LIMIT 1`,
    [project, service, connector],
  )
  if (other.rowCount)
    throw new HTTPException(409, {
      message:
        'This app already has queued or active work on another server. Finish or explicitly cancel that work before changing its selected server.',
    })
}

const forServer = (config: PlatformConfig): PlatformConfig =>
  config.source.type === 'github'
    ? {
        ...config,
        source: {
          ...config.source,
          config: withoutWatchPaths(config.source.config),
        },
      }
    : config
const describeRun = (run: any, source: any) => ({
  steps: describeSteps(run, ['github', 'static'].includes(source.type)),
  commit_url: sourceCommitUrl(source, run.commit),
})
export const platform = new Hono<Env>()
platform.use('*', requireUser)
const base = '/projects/:project/services/:service'
const uuid = z.string().uuid()
platform.get('/projects/:project/hosts', async (c) => {
  await projectAccess(c.get('user'), c.req.param('project'))
  // Host selection is only useful for users allowed to create or deploy services.
  const access = await serviceAccess(c.get('user'), c.req.param('project'))
  const grants = await pool.query(
    "SELECT 1 FROM service_grants WHERE user_id=$1 AND project_slug=$2 AND capability='deploy'",
    [c.get('user').id, c.req.param('project')],
  )
  if (!access.allows('create') && !access.allows('deploy') && !grants.rowCount)
    throw new HTTPException(403)
  const servers = await allowedServers(pool, c.req.param('project'))
  const hosts = (
    await pool.query(
      'SELECT id,name,host,seen,capabilities,public_addresses,dns_targets,private_addresses,EXISTS(SELECT 1 FROM mesh_nodes n WHERE n.connector_id=connectors.id) AS mesh,EXISTS(SELECT 1 FROM mesh_nodes n WHERE n.connector_id=connectors.id AND (n.endpoint IS NOT NULL OR n.visitors)) AS mesh_public FROM connectors WHERE NOT revoked AND ($1::uuid[] IS NULL OR id=ANY($1)) ORDER BY name',
      [servers],
    )
  ).rows
  // A space learns where visitors go, not how the server is reached privately.
  return c.json(
    servers
      ? hosts.map((row) => ({ ...row, host: row.name, private_addresses: [] }))
      : hosts,
  )
})
platform.get(`${base}/configuration`, async (c) => {
  await demandService(
    c.get('user'),
    c.req.param('project'),
    'read',
    c.req.param('service'),
  )
  const rows = (
    await pool.query(
      'SELECT id,created FROM service_revisions WHERE project=$1 AND service=$2 ORDER BY revision_number DESC LIMIT 30',
      [c.req.param('project'), c.req.param('service')],
    )
  ).rows
  const runs = (
    await pool.query(
      // Skipped pushes are counted apart, so many of them never hide the versions to go back to.
      `SELECT * FROM (
         SELECT r.id,r.revision,${runStatus('r')} AS status,${runCancelling('r', 'c')},r.commit,r.created,r.started,r.finished,r.log,r.artifacts,r.steps,r.receipt_order,r.encrypted_shared,v.encrypted_config,
           row_number() OVER (PARTITION BY r.status='skipped' ORDER BY r.receipt_order DESC) AS place
         FROM service_runs r JOIN service_revisions v ON v.id=r.revision JOIN connectors c ON c.id=r.connector_id WHERE v.project=$1 AND v.service=$2
       ) run WHERE place<=30 ORDER BY receipt_order DESC`,
      [c.req.param('project'), c.req.param('service')],
    )
  ).rows
  const asked = (
    await pool.query(
      'SELECT r.build_arguments FROM service_runs r JOIN service_revisions v ON v.id=r.revision WHERE v.project=$1 AND v.service=$2 AND r.build_arguments IS NOT NULL ORDER BY r.receipt_order DESC LIMIT 1',
      [c.req.param('project'), c.req.param('service')],
    )
  ).rows[0]
  const access = await serviceAccess(c.get('user'), c.req.param('project'))
  const can = access.allows('deploy', c.req.param('service'))
  const shared = await sharedNow(
    pool,
    c.req.param('project'),
    c.req.param('service'),
  )
  const live = runs.find((run) => run.status === 'succeeded')
  const release = (
    await pool.query(
      "SELECT compose_state->'targets' AS targets FROM service_release_state WHERE project=$1 AND service=$2",
      [c.req.param('project'), c.req.param('service')],
    )
  ).rows[0]
  return c.json({
    // Which container now runs each Compose service that was replaced.
    compose_targets: release?.targets ?? {},
    // What the Dockerfile asked for with ARG when it was last built.
    build_arguments: asked?.build_arguments ?? null,
    container: await containerName(
      pool,
      c.req.param('project'),
      c.req.param('service'),
    ),
    revisions: rows,
    runs: runs.map(
      ({
        encrypted_config,
        encrypted_shared,
        place,
        receipt_order,
        ...run
      }) => ({
        ...run,
        ...describeRun(run, unseal(encrypted_config).source),
        reason: runReason(run),
      }),
    ),
    can_reveal: access.allows('reveal', c.req.param('service')),
    // Whether saved variables only need a restart.
    restart: can
      ? ((await restartOf(pool, c.req.param('project'), c.req.param('service')))
          ?.restart ?? null)
      : null,
    // What its project shares with it, without the values.
    shared: can
      ? Object.keys(shared.environment).map((name) => ({
          name,
          type: Object.hasOwn(shared.types, name) ? shared.types[name] : null,
        }))
      : [],
    needs_deployment:
      !!rows[0] &&
      (!runs.some(
        (run) => run.revision === rows[0].id && run.status === 'succeeded',
      ) ||
        (!!live &&
          sharedChanged(
            unseal(live.encrypted_config),
            sharedOfRun(live.encrypted_shared),
            shared,
          ))),
  })
})
platform.get(`${base}/configuration/:revision`, async (c) => {
  await demandService(
    c.get('user'),
    c.req.param('project'),
    'deploy',
    c.req.param('service'),
  )
  const row = (
    await pool.query(
      'SELECT encrypted_config FROM service_revisions WHERE id=$1 AND project=$2 AND service=$3',
      [
        uuid.parse(c.req.param('revision')),
        c.req.param('project'),
        c.req.param('service'),
      ],
    )
  ).rows[0]
  if (!row) throw new HTTPException(404)
  const config: any = liftBuildValues(unseal(row.encrypted_config))
  // Configuration is write-only for secrets. Editing preserves masked values server-side.
  for (const key of Object.keys(config.runtime.environment))
    config.runtime.environment[key] = '********'
  if (config.source.registry) config.source.registry.password = '********'
  if (config.source.type === 'compose') config.source.content = '********'
  maskBuildInputs(config)
  return c.json(config)
})
platform.put(`${base}/configuration`, async (c) => {
  const body = z
    .object({
      config: platformConfigSchema,
      previous: uuid.optional(),
      confirmed_removals: z.array(z.string()).default([]),
      plaintext_environment: z.boolean().default(false),
    })
    .strict()
    .parse(await c.req.json())
  const id = randomUUID()
  await permissionTransaction(c.get('user'), async (db, actor) => {
    await demandService(
      actor,
      c.req.param('project'),
      'deploy',
      c.req.param('service'),
      db,
    )
    if (body.plaintext_environment)
      await demandService(
        actor,
        c.req.param('project'),
        'reveal',
        c.req.param('service'),
        db,
      )
    await demandConfigAllowed(db, c.req.param('project'), body.config)
    // Serialize draft writers on the service, including initial draft creation.
    await db.query(
      'SELECT 1 FROM services WHERE project_slug=$1 AND slug=$2 FOR UPDATE',
      [c.req.param('project'), c.req.param('service')],
    )
    await requireSingleQueuedHost(
      db,
      c.req.param('project'),
      c.req.param('service'),
      body.config.connector_id,
    )
    const established = (
      await db.query(
        'SELECT connector_id FROM service_release_state WHERE project=$1 AND service=$2',
        [c.req.param('project'), c.req.param('service')],
      )
    ).rows[0]
    if (established && established.connector_id !== body.config.connector_id)
      throw new HTTPException(409, {
        message:
          'Moving an established service between servers requires a separate reviewed migration.',
      })
    const latest = (
      await db.query(
        'SELECT id FROM service_revisions WHERE project=$1 AND service=$2 ORDER BY revision_number DESC LIMIT 1',
        [c.req.param('project'), c.req.param('service')],
      )
    ).rows[0]
    if ((latest?.id ?? undefined) !== body.previous)
      throw new HTTPException(409, {
        message: 'This draft has changed. Reload before saving.',
      })
    const connector = (
      await db.query(
        'SELECT capabilities FROM connectors WHERE id=$1 AND NOT revoked',
        [body.config.connector_id],
      )
    ).rows[0]
    if (!connector?.capabilities.includes('deploy'))
      throw new HTTPException(409, {
        message: 'Choose a host with deployment support enabled',
      })
    if (
      needsNewConnector(body.config.source) &&
      !connector.capabilities.includes('static-v1')
    )
      throw new HTTPException(409, {
        message:
          'Update the connector on this host before deploying this source.',
      })
    demandCommand(body.config, connector.capabilities)
    pruneTypes(body.config)
    demandVariableTypes(body.config, connector.capabilities)
    if (body.config.source.type === 'static')
      await requireSiteRelease(
        db,
        c.req.param('project'),
        c.req.param('service'),
        body.config.source.release,
      )
    const service = (
      await db.query(
        'SELECT type FROM services WHERE project_slug=$1 AND slug=$2',
        [c.req.param('project'), c.req.param('service')],
      )
    ).rows[0]
    const compose =
      body.config.source.type === 'compose' ||
      (body.config.source.type === 'github' &&
        body.config.source.config.kind === 'compose')
    if ((service.type === 'compose') !== compose) {
      // A new Git service learns what its repository contains during setup.
      // Its type is fixed once anything was deployed.
      const existing = await db.query(
        `SELECT 1 FROM service_runs r JOIN service_revisions v ON v.id=r.revision WHERE v.project=$1 AND v.service=$2
          UNION ALL SELECT 1 FROM deployment_builds b JOIN deployments d ON d.id=b.deployment_id WHERE d.project=$1 AND d.application=$2
          UNION ALL SELECT 1 FROM site_files WHERE project=$1 AND service=$2 LIMIT 1`,
        [c.req.param('project'), c.req.param('service')],
      )
      if (existing.rowCount || body.config.source.type !== 'github')
        throw new HTTPException(400, {
          message: 'Source must match the service type',
        })
      await db.query(
        'UPDATE services SET type=$3 WHERE project_slug=$1 AND slug=$2',
        [
          c.req.param('project'),
          c.req.param('service'),
          compose ? 'compose' : 'application',
        ],
      )
    }
    if (body.previous) {
      const old = (
        await db.query(
          'SELECT encrypted_config FROM service_revisions WHERE id=$1 AND project=$2 AND service=$3',
          [body.previous, c.req.param('project'), c.req.param('service')],
        )
      ).rows[0]
      if (!old) throw new HTTPException(404)
      const config: any = liftBuildValues(unseal(old.encrypted_config))
      preserveBuildInputs(body.config, config)
      const removed = environmentChanges(
        config.runtime.environment,
        body.config.runtime.environment,
      ).removed
      if (
        JSON.stringify([...body.confirmed_removals].sort()) !==
        JSON.stringify(removed)
      )
        throw new HTTPException(409, {
          message: 'Review and confirm removed variable keys before saving.',
        })
      if (
        body.config.source.type === 'compose' &&
        body.config.source.content === '********'
      ) {
        if (config.source.type !== 'compose') throw new HTTPException(400)
        body.config.source.content = config.source.content
      }
      for (const [key, value] of Object.entries(
        body.config.runtime.environment,
      ))
        if (!body.plaintext_environment && value === '********') {
          if (!Object.hasOwn(config.runtime.environment, key))
            throw new HTTPException(400, {
              message: 'Masked variable has no previous value',
            })
          body.config.runtime.environment[key] = config.runtime.environment[key]
        }
      if (
        body.config.source.type === 'image' &&
        body.config.source.registry?.password === '********'
      ) {
        if (!config.source.registry) throw new HTTPException(400)
        body.config.source.registry.password = config.source.registry.password
      }
    }
    await validateRegistryInputs(
      db,
      actor,
      c.req.param('project'),
      c.req.param('service'),
      body.config.build_inputs,
    )
    if (!body.previous)
      preserveBuildInputs(body.config, {
        ...body.config,
        build_inputs: undefined,
      })
    if (body.config.source.type === 'github')
      await validateGitSource(
        db,
        actor,
        c.req.param('project'),
        c.req.param('service'),
        body.config.source.config,
      )
    await db.query(
      'INSERT INTO service_revisions(id,project,service,encrypted_config,source_label,connector_id) VALUES($1,$2,$3,$4,$5,$6)',
      [
        id,
        c.req.param('project'),
        c.req.param('service'),
        seal(body.config),
        body.config.source.type === 'image'
          ? body.config.source.image
          : body.config.source.type === 'compose'
            ? 'Pasted Compose'
            : body.config.source.type === 'static'
              ? 'Uploaded site'
              : body.config.source.config.repository,
        body.config.connector_id,
      ],
    )
    if (body.config.source.type === 'github') {
      const git = {
        ...body.config.source.config,
        managed: true,
        connector_id: body.config.connector_id,
        container_name: await containerName(
          db,
          c.req.param('project'),
          c.req.param('service'),
        ),
      }
      await db.query(
        'INSERT INTO deployments(id,project,application,connector_id,config,webhook_secret,service_revision) VALUES($1,$2,$3,$4,$5,$6,NULL) ON CONFLICT(project,application) DO NOTHING',
        [
          randomUUID(),
          c.req.param('project'),
          c.req.param('service'),
          body.config.connector_id,
          { ...git, enabled: false },
          token(),
        ],
      )
    }
  })
  return c.json({ id }, 201)
})
platform.get(`${base}/variables/:revision`, async (c) => {
  const text = await permissionTransaction(c.get('user'), async (db, actor) => {
    await demandService(
      actor,
      c.req.param('project'),
      'reveal',
      c.req.param('service'),
      db,
    )
    const row = (
      await db.query(
        'SELECT encrypted_config FROM service_revisions WHERE id=$1 AND project=$2 AND service=$3',
        [
          uuid.parse(c.req.param('revision')),
          c.req.param('project'),
          c.req.param('service'),
        ],
      )
    ).rows[0]
    if (!row) throw new HTTPException(404)
    return formatEnvironment(
      liftBuildValues(unseal(row.encrypted_config)).runtime.environment,
    )
  })
  c.header('Cache-Control', 'no-store')
  return c.json({ text })
})
/** The other secrets that the configuration above hides. */
platform.get(`${base}/secrets/:revision`, async (c) => {
  const { project, service, revision } = c.req.param()
  const config = await permissionTransaction(
    c.get('user'),
    async (db, actor) => {
      await demandService(actor, project, 'reveal', service, db)
      const row = (
        await db.query(
          'SELECT encrypted_config FROM service_revisions WHERE id=$1 AND project=$2 AND service=$3',
          [uuid.parse(revision), project, service],
        )
      ).rows[0]
      if (!row) throw new HTTPException(404)
      return liftBuildValues(unseal(row.encrypted_config)) as PlatformConfig
    },
  )
  const { source, build_inputs } = config
  c.header('Cache-Control', 'no-store')
  return c.json({
    content: source.type === 'compose' ? source.content : null,
    registry:
      source.type === 'image' ? (source.registry?.password ?? null) : null,
    registries: build_inputs?.registries ?? [],
    secrets: build_inputs?.secrets ?? {},
  })
})
platform.put(`${base}/variables`, async (c) => {
  const body = z
    .object({
      previous: uuid,
      text: z.string().max(512000),
      confirmed_removals: z.array(z.string()),
    })
    .strict()
    .parse(await c.req.json())
  let environment: Record<string, string>
  try {
    environment = parseEnvironment(body.text)
  } catch (error) {
    throw new HTTPException(400, {
      message:
        error instanceof Error ? error.message : 'Invalid environment document',
    })
  }
  const id = await permissionTransaction(c.get('user'), async (db, actor) => {
    await demandService(
      actor,
      c.req.param('project'),
      'deploy',
      c.req.param('service'),
      db,
    )
    await demandService(
      actor,
      c.req.param('project'),
      'reveal',
      c.req.param('service'),
      db,
    )
    await db.query(
      'SELECT 1 FROM services WHERE project_slug=$1 AND slug=$2 FOR UPDATE',
      [c.req.param('project'), c.req.param('service')],
    )
    const row = (
      await db.query(
        'SELECT id,encrypted_config,source_label,connector_id FROM service_revisions WHERE project=$1 AND service=$2 ORDER BY revision_number DESC LIMIT 1',
        [c.req.param('project'), c.req.param('service')],
      )
    ).rows[0]
    if (!row || row.id !== body.previous)
      throw new HTTPException(409, {
        message: 'This draft has changed. Reload before saving.',
      })
    const config: any = liftBuildValues(unseal(row.encrypted_config))
    const removed = environmentChanges(
      config.runtime.environment,
      environment,
    ).removed
    if (
      JSON.stringify([...body.confirmed_removals].sort()) !==
      JSON.stringify(removed)
    )
      throw new HTTPException(409, {
        message: 'Review and confirm removed variable keys before saving.',
      })
    config.runtime.environment = environment
    pruneTypes(config)
    platformConfigSchema.parse(config)
    const revision = randomUUID()
    await db.query(
      'INSERT INTO service_revisions(id,project,service,encrypted_config,source_label,connector_id) VALUES($1,$2,$3,$4,$5,$6)',
      [
        revision,
        c.req.param('project'),
        c.req.param('service'),
        seal(config),
        row.source_label,
        row.connector_id,
      ],
    )
    return revision
  })
  return c.json({ id }, 201)
})
platform.put(`${base}/automatic-deployment`, async (c) => {
  const body = z
    .object({ enabled: z.boolean() })
    .strict()
    .parse(await c.req.json())
  await permissionTransaction(c.get('user'), async (db, actor) => {
    await demandService(
      actor,
      c.req.param('project'),
      'deploy',
      c.req.param('service'),
      db,
    )
    const row = (
      await db.query(
        'SELECT config,service_revision FROM deployments WHERE project=$1 AND application=$2 FOR UPDATE',
        [c.req.param('project'), c.req.param('service')],
      )
    ).rows[0]
    if (!row)
      throw new HTTPException(404, {
        message: 'Save the source and complete deployment setup first.',
      })
    // Only pushes listen to this. Deployments from a person or the API do not.
    await db.query(
      'UPDATE deployments SET auto_deploy=$3 WHERE project=$1 AND application=$2',
      [c.req.param('project'), c.req.param('service'), body.enabled],
    )
    if (body.enabled) {
      if (!row.service_revision)
        throw new HTTPException(409, {
          message:
            'Deploy a reviewed versioned draft before enabling push deployments.',
        })
      await validateGitSource(
        db,
        actor,
        c.req.param('project'),
        c.req.param('service'),
        row.config,
      )
      const problem = await ensureWebhook(
        db,
        c.req.param('project'),
        c.req.param('service'),
        { ...row.config, enabled: true },
      )
      if (
        !(await autoDeployAvailable(
          db,
          c.req.param('project'),
          c.req.param('service'),
          { ...row.config, enabled: true },
        ))
      )
        throw new HTTPException(409, {
          message:
            problem ??
            'Configure a signed webhook first. Manual deployments remain available.',
        })
    }
    await db.query(
      "UPDATE deployments SET config=jsonb_set(config,'{enabled}',$3::jsonb),configured_by=$4 WHERE project=$1 AND application=$2",
      [
        c.req.param('project'),
        c.req.param('service'),
        JSON.stringify(body.enabled),
        actor.id,
      ],
    )
  })
  return c.json({ enabled: body.enabled })
})
platform.post(`${base}/deploy`, async (c) => {
  const body = z
    .object({
      revision: uuid,
      request_key: uuid,
      commit: z
        .string()
        .regex(/^[a-f0-9]{40}$/)
        .optional(),
      rollback: uuid.optional(),
      // Only new variables, for what was built before.
      restart: z.literal(true).optional(),
    })
    .strict()
    .refine(
      (value) => !value.restart || (!value.commit && !value.rollback),
      'A restart keeps the version that is running',
    )
    .parse(await c.req.json())
  const id = await permissionTransaction(c.get('user'), async (db, actor) => {
    await demandService(
      actor,
      c.req.param('project'),
      'deploy',
      c.req.param('service'),
      db,
    )
    const row = (
      await db.query(
        'SELECT * FROM service_revisions WHERE id=$1 AND project=$2 AND service=$3 FOR UPDATE',
        [body.revision, c.req.param('project'), c.req.param('service')],
      )
    ).rows[0]
    if (!row) throw new HTTPException(404)
    const config = unseal(row.encrypted_config)
    await demandConfigAllowed(db, c.req.param('project'), config)
    await requireSingleQueuedHost(
      db,
      c.req.param('project'),
      c.req.param('service'),
      config.connector_id,
    )
    const established = (
      await db.query(
        'SELECT connector_id FROM service_release_state WHERE project=$1 AND service=$2',
        [c.req.param('project'), c.req.param('service')],
      )
    ).rows[0]
    if (established && established.connector_id !== config.connector_id)
      throw new HTTPException(409, {
        message:
          'This revision targets a different server. Moving an established service requires a reviewed migration.',
      })
    const activeHost = (
      await db.query(
        'SELECT capabilities FROM connectors WHERE id=$1 AND NOT revoked',
        [config.connector_id],
      )
    ).rows[0]
    if (!activeHost?.capabilities.includes('deploy'))
      throw new HTTPException(409, {
        message:
          'The deployment host is revoked or no longer supports deployments',
      })
    await validateRegistryInputs(
      db,
      actor,
      c.req.param('project'),
      c.req.param('service'),
      config.build_inputs,
    )
    if (config.source.type === 'github')
      await validateGitSource(
        db,
        actor,
        c.req.param('project'),
        c.req.param('service'),
        config.source.config,
      )
    if (
      needsNewConnector(config.source) &&
      !activeHost.capabilities.includes('static-v1')
    )
      throw new HTTPException(409, {
        message:
          'Update the connector on this host before deploying this source.',
      })
    demandCommand(config, activeHost.capabilities)
    let shared = await sharedNow(
      db,
      c.req.param('project'),
      c.req.param('service'),
    )
    if (config.source.type === 'static' && !body.rollback && !body.restart)
      await requireSiteRelease(
        db,
        c.req.param('project'),
        c.req.param('service'),
        config.source.release,
      )
    if (body.rollback) {
      const old = (
        await db.query(
          "SELECT r.artifacts,r.revision,r.encrypted_shared FROM service_runs r JOIN service_revisions v ON v.id=r.revision WHERE r.id=$1 AND v.project=$2 AND v.service=$3 AND r.status='succeeded'",
          [body.rollback, c.req.param('project'), c.req.param('service')],
        )
      ).rows[0]
      if (!old || old.revision !== body.revision || !old.artifacts)
        throw new HTTPException(400, {
          message:
            'Choose the revision of a successful deployment for rollback',
        })
      // That version comes back with what it got then.
      shared = sharedOfRun(old.encrypted_shared)
    }
    demandVariableTypes(withShared(config, shared), activeHost.capabilities)
    const existing = (
      await db.query(
        'SELECT r.id FROM service_runs r JOIN service_revisions v ON v.id=r.revision WHERE r.request_key=$1 AND v.project=$2 AND v.service=$3',
        [body.request_key, c.req.param('project'), c.req.param('service')],
      )
    ).rows[0]
    if (existing) return existing.id
    let live: Awaited<ReturnType<typeof restartOf>>
    if (body.restart) {
      // A push takes this lock too. One that is waiting brings newer code,
      // which a restart after it would undo.
      await db.query(
        'SELECT 1 FROM deployments WHERE project=$1 AND application=$2 FOR UPDATE',
        [c.req.param('project'), c.req.param('service')],
      )
      const busy = await db.query(
        `SELECT 1 FROM service_runs r JOIN service_revisions v ON v.id=r.revision WHERE v.project=$1 AND v.service=$2 AND r.status IN ('queued','running')
         UNION ALL SELECT 1 FROM deployment_builds b JOIN deployments d ON d.id=b.deployment_id WHERE d.project=$1 AND d.application=$2 AND b.status IN ('queued','running') LIMIT 1`,
        [c.req.param('project'), c.req.param('service')],
      )
      if (busy.rowCount)
        throw new HTTPException(409, {
          message:
            'This app is being deployed. Restart it with the new variables after that.',
        })
      live = await restartOf(db, c.req.param('project'), c.req.param('service'))
      if (!live?.restart.possible || live.revision !== row.id)
        throw new HTTPException(409, {
          message:
            'This needs a deployment, because more than variables of the running app changed or the build uses them',
        })
    }
    if (live) shared = live.shared
    if (config.source.type === 'github') {
      await ensureWebhook(
        db,
        c.req.param('project'),
        c.req.param('service'),
        config.source.config,
      )
      const git = {
        ...config.source.config,
        enabled: await autoDeployAvailable(
          db,
          c.req.param('project'),
          c.req.param('service'),
          config.source.config,
        ),
        managed: true,
        connector_id: config.connector_id,
        container_name: await containerName(
          db,
          c.req.param('project'),
          c.req.param('service'),
        ),
      }
      await db.query(
        'UPDATE deployments SET connector_id=$1,config=$2,service_revision=$3,configured_by=$6 WHERE project=$4 AND application=$5',
        [
          config.connector_id,
          git,
          row.id,
          c.req.param('project'),
          c.req.param('service'),
          actor.id,
        ],
      )
    } else {
      await db.query(
        "UPDATE deployments SET config=jsonb_set(config,'{enabled}','false'),service_revision=NULL WHERE project=$1 AND application=$2",
        [c.req.param('project'), c.req.param('service')],
      )
    }
    const commit =
      body.commit ??
      live?.commit ??
      (config.source.type === 'github' && !body.rollback
        ? await latestCommit(
            db,
            c.req.param('project'),
            config.source.config,
            c.req.param('service'),
          )
        : null)
    if (config.source.type === 'github' && !commit && !body.rollback)
      throw new HTTPException(400, {
        message: config.source.config.provider_url
          ? `The branch ${config.source.config.branch} no longer exists. Choose another branch or enter a commit.`
          : 'Enter a full commit SHA for Git deployments',
      })
    const run = randomUUID()
    const artifacts = body.rollback
      ? (
          await db.query('SELECT artifacts FROM service_runs WHERE id=$1', [
            body.rollback,
          ])
        ).rows[0].artifacts
      : (live?.artifacts ?? null)
    await db.query(
      'INSERT INTO service_runs(id,revision,connector_id,request_key,artifacts,commit,requested_by,encrypted_shared,manual) VALUES($1,$2,$3,$4,$5,$6,$7,$8,true)',
      [
        run,
        row.id,
        config.connector_id,
        body.request_key,
        artifacts,
        commit,
        actor.id,
        seal(shared),
      ],
    )
    return run
  })
  return c.json({ id }, 202)
})

/** The names a server finds on the container itself. */
const labelsOf = (row: any) => ({
  project: row.data.project ?? row.project,
  application: row.data.application ?? row.application,
})
export async function containerPermission(
  user: User,
  project: string,
  connector: string,
  container: string,
  capability: string,
) {
  const access = await projectAccess(user, project)
  const row = (
    await pool.query(
      `SELECT * FROM (${inventoryQuery}) inventory WHERE project=$1 AND connector_id=$2 AND container_id=$3`,
      [project, connector, container],
    )
  ).rows[0]
  if (!row) throw new HTTPException(404, { message: 'Container not found' })
  if (!access.can_manage_access) {
    const allowed = await pool.query(
      `SELECT 1 FROM container_grants WHERE user_id=$1 AND project_slug=$2 AND capability=$3 AND (kind='all' OR (connector_id=$4 AND ((kind='id' AND target=$5) OR (kind='name' AND target=$6))))`,
      [user.id, project, capability, connector, container, row.data.name],
    )
    if (!allowed.rowCount)
      throw new HTTPException(403, {
        message: `${capability} permission required`,
      })
  }
  if (row.stale)
    throw new HTTPException(409, { message: 'Host inventory is stale' })
  return row
}
platform.get(
  '/projects/:project/containers/:connector/:container/logs',
  async (c) => {
    const connector = uuid.parse(c.req.param('connector')),
      container = z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .parse(c.req.param('container'))
    await containerPermission(
      c.get('user'),
      c.req.param('project'),
      connector,
      container,
      'logs',
    )
    c.header('X-Accel-Buffering', 'no')
    return streamSSE(c, async (stream) => {
      while (!stream.aborted) {
        try {
          const user = await currentUser(c)
          if (!user) throw new HTTPException(401)
          const row = await containerPermission(
            user,
            c.req.param('project'),
            connector,
            container,
            'logs',
          )
          const host = (
            await pool.query(
              'SELECT capabilities FROM connectors WHERE id=$1 AND NOT revoked',
              [connector],
            )
          ).rows[0]
          if (!host?.capabilities.includes('runtime'))
            throw new HTTPException(409)
          const result = await connectorRpc(connector, {
            kind: 'runtime',
            action: 'logs',
            container,
            owner: user.id,
            ...labelsOf(row),
          })
          const current = await currentUser(c)
          if (!current) throw new HTTPException(401)
          await containerPermission(
            current,
            c.req.param('project'),
            connector,
            container,
            'logs',
          )
          if (!stream.aborted)
            await stream.writeSSE({ data: JSON.stringify(result) })
        } catch {
          if (!stream.aborted)
            await stream.writeSSE({
              event: 'unavailable',
              data: 'Log access ended or host unavailable',
            })
          break
        }
        await stream.sleep(1500)
      }
    })
  },
)
platform.get(
  '/projects/:project/containers/:connector/:container/permissions',
  async (c) => {
    const connector = uuid.parse(c.req.param('connector')),
      container = z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .parse(c.req.param('container'))
    await projectAccess(c.get('user'), c.req.param('project'))
    const host = (
      await pool.query(
        'SELECT capabilities FROM connectors WHERE id=$1 AND NOT revoked',
        [connector],
      )
    ).rows[0]
    const permissions: Record<string, boolean> = {
      available: !!host?.capabilities.includes('runtime'),
    }
    for (const capability of [
      'logs',
      'lifecycle',
      'terminal',
      'configuration',
    ]) {
      try {
        await containerPermission(
          c.get('user'),
          c.req.param('project'),
          connector,
          container,
          capability,
        )
        permissions[capability] = permissions.available!
      } catch {
        permissions[capability] = false
      }
    }
    return c.json(permissions)
  },
)
platform.post(
  '/projects/:project/containers/:connector/:container/operation',
  async (c) => {
    const body = runtimeRequestSchema.parse(await c.req.json())
    const capability = body.action.startsWith('terminal-')
      ? 'terminal'
      : body.action === 'logs'
        ? 'logs'
        : ['inspect', 'update'].includes(body.action)
          ? 'configuration'
          : 'lifecycle'
    const connector = uuid.parse(c.req.param('connector')),
      container = z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .parse(c.req.param('container'))
    const actor = await currentUser(c)
    if (!actor) throw new HTTPException(401)
    // Memory and CPU of a space are set when it deploys, never on the side.
    if (body.action === 'update')
      await demandOutsideSpace(pool, actor, c.req.param('project'))
    const row = await containerPermission(
      actor,
      c.req.param('project'),
      connector,
      container,
      capability,
    )
    const host = (
      await pool.query(
        'SELECT capabilities FROM connectors WHERE id=$1 AND NOT revoked',
        [connector],
      )
    ).rows[0]
    if (!host?.capabilities.includes('runtime'))
      throw new HTTPException(409, {
        message: 'Runtime operations are not enabled on this host',
      })
    const result = await connectorRpc(connector, {
      kind: 'runtime',
      ...body,
      container,
      ...labelsOf(row),
      owner: actor.id,
    })
    // Recheck grants after waiting for a host, before returning logs or terminal output.
    try {
      const current = await currentUser(c)
      if (!current) throw new HTTPException(401)
      await containerPermission(
        current,
        c.req.param('project'),
        connector,
        container,
        capability,
      )
    } catch (error) {
      if (body.action === 'terminal-open' && result.session)
        void connectorRpc(connector, {
          kind: 'runtime',
          action: 'terminal-close',
          container,
          owner: actor.id,
          session: result.session,
        }).catch(() => {})
      throw error
    }
    return c.json(result)
  },
)
platform.get(`${base}/domains`, async (c) => {
  await demandService(
    c.get('user'),
    c.req.param('project'),
    'read',
    c.req.param('service'),
  )
  const inSpace = !!(await spaceOf(pool, c.req.param('project')))
  return c.json(
    (
      await pool.query(
        `SELECT d.*,s.desired,s.applied,s.error AS proxy_error,
          -- The server also knows the names of other people, so only this one.
          COALESCE(s.certificates->>(d.config->>'hostname'),'pending') AS certificate_state,s.certificate_details->(d.config->>'hostname') AS certificate,
          (SELECT json_build_object('issuer',u.issuer,'expires',u.expires) FROM domain_certificates u WHERE u.hostname=d.config->>'hostname') AS uploaded,${cloudflareOpen('d', 'f')} AS open,${gateColumn("d.config->>'hostname'")},
          (SELECT json_build_object('name',w.name,'expires',w.expires,'issuer',w.issuer,'uploaded',w.uploaded,'error',w.error) FROM wildcard_domains w
            WHERE w.connector_id=d.connector_id AND d.cloudflare_tunnel IS NULL AND w.name=substr(d.config->>'hostname',strpos(d.config->>'hostname','.')+1)) AS wildcard,
          (SELECT h.name FROM domain_paths p JOIN connectors h ON h.id=p.connector_id WHERE p.domain=d.id AND p.kind='entry') AS former_entry,
          CASE WHEN d.cloudflare_tunnel IS NULL THEN COALESCE(s.error,CASE WHEN s.skipped ? (SELECT COALESCE(a.runtime_project,a.project_slug)||'/'||COALESCE(a.runtime_service,a.slug) FROM services a WHERE a.project_slug=d.project AND a.slug=d.service) THEN 'The app behind this domain is not running' END,n.status->>'error',n.status->'services'->>(d.id::text)) ELSE ${cloudflareError('d', 'f')} END AS error
         FROM service_domains d LEFT JOIN proxy_status s USING(connector_id) LEFT JOIN mesh_nodes n ON n.connector_id=d.target_connector LEFT JOIN cloudflare_status f ON f.connector_id=d.connector_id WHERE d.project=$1 AND d.service=$2 ORDER BY d.config->>'hostname'`,
        [c.req.param('project'), c.req.param('service')],
      )
    ).rows.map((row) =>
      // The proxy is shared, so its message may name the app of someone else.
      inSpace && row.proxy_error
        ? {
            ...row,
            error: 'This server cannot route the domain right now.',
            proxy_error: undefined,
          }
        : { ...row, proxy_error: undefined },
    ),
  )
})
platform.post(`${base}/domains`, async (c) => {
  const body = z
    .object({
      connector_id: uuid,
      // The server running the container, when another one receives visitors.
      target_connector: uuid.optional(),
      // Let Cloudflare receive the visitors for a name in this DNS zone.
      cloudflare: z.object({ zone: uuid }).strict().optional(),
      config: domainSchema,
    })
    .strict()
    .parse(await c.req.json())
  const project = c.req.param('project'),
    service = c.req.param('service')
  const demandAllowed = async (db: Pick<PoolClient, 'query'>) => {
    await demandServerAllowed(db, project, body.connector_id)
    if (body.target_connector)
      await demandServerAllowed(db, project, body.target_connector)
    await demandHostnameAllowed(db, project, body.config.hostname)
  }
  const ownsContainer = async (
    db: Pick<PoolClient, 'query'>,
    connector: string,
  ) => {
    const target = await db.query(
      `SELECT 1 FROM (${inventoryQuery}) inventory WHERE project=$1 AND application=$2 AND connector_id=$3 AND data->>'name'=$4`,
      [project, service, connector, body.config.container],
    )
    if (target.rowCount) return
    // An address can be chosen before the first deployment creates the
    // container. Servers check the owner again before they route to it, and
    // older ones would hold up every other domain until it exists.
    const upcoming = await db.query(
      `SELECT 1 FROM services s, connectors c WHERE s.project_slug=$1 AND s.slug=$2 AND s.type='application'
       AND $4=('kloud-'||COALESCE(s.runtime_project,s.project_slug)||'-'||COALESCE(s.runtime_service,s.slug)) AND c.id=$3 AND 'restricted-v1'=ANY(c.capabilities)
       AND NOT EXISTS(SELECT 1 FROM (${inventoryQuery}) i WHERE i.project=$1 AND i.application=$2)`,
      [project, service, connector, body.config.container],
    )
    if (!upcoming.rowCount)
      throw new HTTPException(400, {
        message: 'Choose a running container assigned to this service',
      })
  }
  if (body.cloudflare) {
    if (body.target_connector || body.config.path !== '/')
      throw new HTTPException(400, {
        message: 'A Cloudflare Tunnel serves the whole domain',
      })
    await publishThroughCloudflare(
      c.get('user'),
      {
        project,
        connector: body.connector_id,
        zone: body.cloudflare.zone,
        hostname: body.config.hostname,
      },
      async (db, actor) => {
        await demandService(actor, project, 'deploy', service, db)
        await demandAllowed(db)
        await ownsContainer(db, body.connector_id)
      },
      async (db, route) => {
        await db.query(
          'INSERT INTO service_domains(id,project,service,connector_id,config,mesh_port,cloudflare_tunnel) VALUES($1,$2,$3,$4,$5,$6,$7)',
          [
            route.id,
            project,
            service,
            body.connector_id,
            { ...body.config, https: true, redirect: true },
            route.port,
            route.tunnel,
          ],
        )
      },
      'service_domains',
    )
    return c.json({ saved: true }, 201)
  }
  const id = randomUUID()
  const runsOn = body.target_connector ?? body.connector_id
  const remote = runsOn !== body.connector_id
  await permissionTransaction(c.get('user'), async (db, actor) => {
    await demandService(
      actor,
      c.req.param('project'),
      'deploy',
      c.req.param('service'),
      db,
    )
    const host = (
      await db.query(
        'SELECT capabilities FROM connectors WHERE id=$1 AND NOT revoked',
        [body.connector_id],
      )
    ).rows[0]
    if (!host?.capabilities.includes('proxy'))
      throw new HTTPException(409, {
        message: 'Managed NGINX is not enabled on this host',
      })
    // The same connector release added static sites and automatic networks.
    if (!body.config.network && !host.capabilities.includes('static-v1'))
      throw new HTTPException(400, {
        message:
          'Enter the Docker network, or update the connector on this host.',
      })
    // Shared with tunnels, so a hostname cannot be claimed twice at once.
    await db.query('SELECT pg_advisory_xact_lock(842196)')
    await demandAllowed(db)
    await sweepCertificates(db)
    if (
      (
        await db.query("SELECT 1 FROM tunnels WHERE entry->>'hostname'=$1", [
          body.config.hostname,
        ])
      ).rowCount
    )
      throw new HTTPException(409, {
        message: 'A tunnel already uses this domain',
      })
    const peers = (
      await db.query(
        "SELECT connector_id,config,cloudflare_tunnel FROM service_domains WHERE config->>'hostname'=$1",
        [body.config.hostname],
      )
    ).rows
    if (
      peers.some(
        (peer) =>
          peer.cloudflare_tunnel ||
          peer.connector_id !== body.connector_id ||
          peer.config.https !== body.config.https ||
          peer.config.redirect !== body.config.redirect,
      )
    )
      throw new HTTPException(409, {
        message: 'Routes for a hostname must share one host and HTTPS policy',
      })
    await demandWildcardServer(db, body.config.hostname, body.connector_id)
    await ownsContainer(db, runsOn)
    const meshPort = remote
      ? await reserveRoutePort(db, body.connector_id, runsOn)
      : null
    await db.query(
      'INSERT INTO service_domains(id,project,service,connector_id,config,target_connector,mesh_port) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [
        id,
        c.req.param('project'),
        c.req.param('service'),
        body.connector_id,
        body.config,
        remote ? runsOn : null,
        meshPort,
      ],
    )
  })
  return c.json({ saved: true, id }, 201)
})
platform.post(`${base}/domains/:id/dns`, async (c) => {
  const body = z
    .object({ zone: uuid, type: z.enum(['A', 'AAAA']), address: z.string() })
    .strict()
    .parse(await c.req.json())
  if (
    !(body.type === 'A'
      ? isPublicIPv4(body.address)
      : isPublicIPv6(body.address))
  )
    throw new HTTPException(400, {
      message: 'Enter a valid public address for this record type.',
    })
  const result = await permissionTransaction(
    c.get('user'),
    async (db, actor) => {
      await demandService(
        actor,
        c.req.param('project'),
        'deploy',
        c.req.param('service'),
        db,
      )
      const route = (
        await db.query(
          'SELECT config FROM service_domains WHERE id=$1 AND project=$2 AND service=$3 FOR UPDATE',
          [
            uuid.parse(c.req.param('id')),
            c.req.param('project'),
            c.req.param('service'),
          ],
        )
      ).rows[0]
      if (!route) throw new HTTPException(404)
      const result = await ensureDomainDns(
        db,
        actor,
        c.req.param('project'),
        body.zone,
        { type: body.type, name: route.config.hostname, content: body.address },
      )
      await db.query(
        'UPDATE service_domains SET dns_status=jsonb_set(dns_status,ARRAY[$2]::text[],$3::jsonb) WHERE id=$1',
        [
          c.req.param('id'),
          body.type,
          JSON.stringify({
            status: 'configured',
            address: body.address,
            at: new Date().toISOString(),
          }),
        ],
      )
      return result
    },
  )
  return c.json({ ...result, status: 'configured' })
})
platform.delete(`${base}/domains/:id`, async (c) => {
  await permissionTransaction(c.get('user'), async (db, actor) => {
    await demandService(
      actor,
      c.req.param('project'),
      'deploy',
      c.req.param('service'),
      db,
    )
    await db.query(
      'DELETE FROM service_domains WHERE id=$1 AND project=$2 AND service=$3',
      [
        uuid.parse(c.req.param('id')),
        c.req.param('project'),
        c.req.param('service'),
      ],
    )
    await sweepCertificates(db)
  })
  await sweepCloudflare()
  return c.json({ removed: true })
})
/** The hostname behind a route, for someone who may change that app. */
async function ownRoute(db: PoolClient, actor: User, c: Context<Env>) {
  const project = c.req.param('project')!,
    service = c.req.param('service')!
  await demandService(actor, project, 'deploy', service, db)
  const route = (
    await db.query(
      'SELECT connector_id,config,cloudflare_tunnel FROM service_domains WHERE id=$1 AND project=$2 AND service=$3 FOR UPDATE',
      [uuid.parse(c.req.param('id')), project, service],
    )
  ).rows[0]
  if (!route) throw new HTTPException(404)
  if (route.cloudflare_tunnel || !route.config.https)
    throw new HTTPException(409, {
      message: route.cloudflare_tunnel
        ? 'Visitors of this domain arrive at Cloudflare, which also provides its certificate'
        : 'Turn on HTTPS for this domain first',
    })
  return route as { connector_id: string; config: { hostname: string } }
}
platform.put(`${base}/domains/:id/certificate`, async (c) => {
  const body = certificateBody.parse(await c.req.json())
  return c.json(
    await permissionTransaction(c.get('user'), async (db, actor) => {
      const route = await ownRoute(db, actor, c)
      return saveCertificate(
        db,
        actor.id,
        route.connector_id,
        route.config.hostname,
        body,
      )
    }),
  )
})
platform.delete(`${base}/domains/:id/certificate`, async (c) => {
  await permissionTransaction(c.get('user'), async (db, actor) => {
    const route = await ownRoute(db, actor, c)
    await removeCertificate(db, route.config.hostname)
  })
  return c.json({ removed: true })
})

platform.put(`${base}/domains/:id/gate`, async (c) => {
  const body = gateBody.parse(await c.req.json())
  await permissionTransaction(c.get('user'), async (db, actor) => {
    const route = await ownRoute(db, actor, c)
    await saveGate(
      db,
      actor.id,
      route.connector_id,
      route.config.hostname,
      body,
    )
  })
  return c.json({ saved: true })
})
platform.delete(`${base}/domains/:id/gate`, async (c) => {
  await permissionTransaction(c.get('user'), async (db, actor) => {
    const route = await ownRoute(db, actor, c)
    await removeGate(db, route.config.hostname)
  })
  return c.json({ removed: true })
})

export const platformWorker = new Hono<{ Variables: { connector: string } }>()
platformWorker.use('/connectors/platform/*', async (c, next) => {
  const value = c.req
    .header('authorization')
    ?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1]
  const row = value
    ? (
        await pool.query(
          'SELECT id FROM connectors WHERE token=$1 AND NOT revoked',
          [digest(value)],
        )
      ).rows[0]
    : null
  if (!row) throw new HTTPException(401)
  c.set('connector', row.id)
  await next()
})
platformWorker.post('/connectors/platform/claim', async (c) => {
  const connector = c.get('connector')
  const job = await transaction(async (db) => {
    if (
      !(
        await db.query(
          'SELECT id FROM connectors WHERE id=$1 AND NOT revoked FOR UPDATE',
          [connector],
        )
      ).rowCount
    )
      throw new HTTPException(401)
    const host = (
      await db.query('SELECT capabilities FROM connectors WHERE id=$1', [
        connector,
      ])
    ).rows[0]
    if (!host?.capabilities.includes('rollout-v1')) return null
    // An interrupted cutover is reconciled, never executed again as a new deployment.
    const interrupted = (
      await db.query(
        `SELECT r.*,v.project,v.service,v.encrypted_config,x.candidate,x.previous,x.stage,x.details
      FROM service_runs r JOIN service_revisions v ON v.id=r.revision JOIN service_rollouts x ON x.run=r.id
      WHERE r.connector_id=$1 AND r.status='running' AND x.updated < now()-interval '90 seconds'
      ORDER BY r.receipt_order LIMIT 1 FOR UPDATE OF r,x`,
        [connector],
      )
    ).rows[0]
    if (interrupted) {
      await db.query('UPDATE service_rollouts SET updated=now() WHERE run=$1', [
        interrupted.id,
      ])
      await db.query(
        'UPDATE service_runs SET applying=COALESCE(applying,now()) WHERE id=$1',
        [interrupted.id],
      )
      const {
        encrypted_config,
        encrypted_shared,
        candidate,
        previous,
        stage,
        details,
        ...rest
      } = interrupted
      return {
        ...rest,
        ...(await jobNames(db, interrupted.project, interrupted.service)),
        config: forServer(
          applyVariableTypes(
            withShared(unseal(encrypted_config), sharedOfRun(encrypted_shared)),
          ),
        ),
        reconcile: { candidate, previous, stage, details },
        serving: previous,
      }
    }
    await db.query(
      `INSERT INTO service_release_state(project,service,connector_id,paused,reason)
      SELECT v.project,v.service,r.connector_id,true,'Worker disconnected before a known serving state was established'
      FROM service_runs r JOIN service_revisions v ON v.id=r.revision
      WHERE r.connector_id=$1 AND r.status='running' AND r.started < now()-interval '40 minutes'
      ON CONFLICT(project,service) DO UPDATE SET paused=true,reason=EXCLUDED.reason,updated=now()`,
      [connector],
    )
    await db.query(
      "UPDATE service_runs SET status='failed',cancel_requested=NULL,finished=now(),log='Worker disconnected; serving state must be reconciled before this app can dispatch again' WHERE connector_id=$1 AND status='running' AND started < now()-interval '40 minutes'",
      [connector],
    )
    if (
      (
        await db.query(
          "SELECT 1 FROM service_runs WHERE connector_id=$1 AND status='running' UNION ALL SELECT 1 FROM deployment_builds b JOIN deployments d ON d.id=b.deployment_id WHERE b.config->>'connector_id'=$1::text AND b.status='running'",
          [connector],
        )
      ).rowCount
    )
      return null
    const row = (
      await db.query(
        "SELECT r.*,v.project,v.service,v.encrypted_config FROM service_runs r JOIN service_revisions v ON v.id=r.revision LEFT JOIN service_release_state state ON state.project=v.project AND state.service=v.service WHERE r.connector_id=$1 AND r.status='queued' AND NOT COALESCE(state.paused,false) AND NOT EXISTS (SELECT 1 FROM app_moves m WHERE m.project=v.project AND m.service=v.service) AND NOT EXISTS (SELECT 1 FROM deployment_pauses p JOIN deployments d ON d.id=p.deployment WHERE d.project=v.project AND d.application=v.service) AND NOT EXISTS (SELECT 1 FROM service_runs older JOIN service_revisions ov ON ov.id=older.revision WHERE ov.project=v.project AND ov.service=v.service AND older.status IN ('queued','running') AND older.receipt_order<r.receipt_order) AND NOT EXISTS (SELECT 1 FROM deployment_builds b JOIN deployments d ON d.id=b.deployment_id WHERE d.project=v.project AND d.application=v.service AND b.status IN ('queued','running') AND b.receipt_order<r.receipt_order) ORDER BY r.receipt_order LIMIT 1 FOR UPDATE OF r,v",
        [connector],
      )
    ).rows[0]
    if (!row) return null
    const {
      encrypted_config,
      encrypted_dispatch_secrets,
      encrypted_shared,
      ...rest
    } = row
    // A push has not said yet what the app gets from its project.
    const shared = encrypted_shared
      ? sharedOfRun(encrypted_shared)
      : await sharedNow(db, row.project, row.service)
    await db.query(
      "UPDATE service_runs SET status='running',started=now(),encrypted_shared=$2 WHERE id=$1",
      [row.id, encrypted_shared ?? seal(shared)],
    )
    const saved = withShared(unseal(encrypted_config), shared)
    const automatic_arguments = automaticArguments(saved)
    const desired = applyVariableTypes(saved)
    let source_auth
    let site
    let guest
    try {
      const actor = (
        await db.query(
          'SELECT id,username,admin,capabilities FROM users WHERE id=$1 AND NOT disabled',
          [row.requested_by],
        )
      ).rows[0]
      if (!actor) throw new Error('Deployment actor unavailable')
      await demandService(actor, row.project, 'deploy', row.service, db)
      // The limits may have changed since this was queued.
      await demandConfigAllowed(db, row.project, desired)
      guest = await reserve(db, row.project, row.service, {
        memory_mb: desired.runtime.memoryMb,
        cpus: desired.runtime.cpus,
      })
      const established = (
        await db.query(
          'SELECT connector_id FROM service_release_state WHERE project=$1 AND service=$2',
          [row.project, row.service],
        )
      ).rows[0]
      if (established && established.connector_id !== connector)
        throw new Error(
          'Application host migration requires a deliberate cutover',
        )
      source_auth =
        desired.source.type === 'github'
          ? await resolveGitSource(
              db,
              row.project,
              row.service,
              desired.source.config,
            )
          : undefined
      if (desired.source.type === 'static' && !row.artifacts)
        site = await requireSiteRelease(
          db,
          row.project,
          row.service,
          desired.source.release,
        )
      desired.build_inputs = await resolveRegistryInputs(
        db,
        row.project,
        row.service,
        desired.build_inputs,
      )
    } catch (error) {
      await db.query(
        "UPDATE service_runs SET status='failed',finished=now(),log=$2 WHERE id=$1",
        [
          row.id,
          error instanceof SpaceLimitError
            ? error.message
            : desired.source.type === 'static'
              ? 'The uploaded files or deployment permission are no longer available. Publish the site again.'
              : 'Source connection authorization is no longer available; select an authorized connection before deploying again',
        ],
      )
      return null
    }
    if (source_auth && desired.source.type === 'github')
      await db.query(
        'UPDATE git_connection_apps SET used=now() WHERE once AND used IS NULL AND connection=$1 AND project=$2 AND service=$3',
        [desired.source.config.connection_id, row.project, row.service],
      )
    await db.query(
      'UPDATE service_runs SET encrypted_dispatch_secrets=$2 WHERE id=$1',
      [row.id, seal(dispatchSecrets(desired, source_auth))],
    )
    const release = (
      await db.query(
        'SELECT serving,compose_state FROM service_release_state WHERE project=$1 AND service=$2',
        [row.project, row.service],
      )
    ).rows[0]
    return {
      ...rest,
      ...(await jobNames(db, row.project, row.service)),
      config: forServer(desired),
      automatic_arguments,
      cancellable: true,
      source_auth,
      site,
      ...(guest ? { guest } : {}),
      serving: release?.serving,
      compose_state: release?.compose_state,
    }
  })
  return c.json({ job })
})
platformWorker.get('/connectors/platform/:id/site/:sha256', async (c) => {
  const row = (
    await pool.query(
      "SELECT v.project,v.service,v.encrypted_config FROM service_runs r JOIN service_revisions v ON v.id=r.revision WHERE r.id=$1 AND r.connector_id=$2 AND r.status='running'",
      [uuid.parse(c.req.param('id')), c.get('connector')],
    )
  ).rows[0]
  const source = row ? unseal(row.encrypted_config).source : null
  if (source?.type !== 'static') throw new HTTPException(404)
  const content = await siteBlob(
    row.project,
    row.service,
    source.release,
    z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .parse(c.req.param('sha256')),
  )
  return c.body(new Uint8Array(content), 200, {
    'Content-Type': 'application/octet-stream',
  })
})
platformWorker.post('/connectors/platform/:id/result', async (c) => {
  const result = z
    .object({
      status: z.enum(['succeeded', 'failed', 'skipped']),
      uncertain: z.boolean().optional(),
      cancelled: z.boolean().optional(),
      log: z.string().max(48000),
      artifacts: z.record(z.string(), z.string().max(500)).nullable(),
      build_arguments: z
        .array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,199}$/))
        .max(200)
        .optional(),
    })
    .strict()
    .parse(await c.req.json())
  const connector = c.get('connector')
  const row = (
    await pool.query(
      'SELECT 1 FROM service_runs WHERE id=$1 AND connector_id=$2',
      [uuid.parse(c.req.param('id')), connector],
    )
  ).rows[0]
  if (!row) throw new HTTPException(404)
  if (result.uncertain) {
    await pool.query(
      `UPDATE service_release_state s SET paused=true,reason='Serving state requires reconciliation',updated=now() FROM service_rollouts x WHERE x.run=$1 AND x.connector_id=$2 AND s.project=x.project AND s.service=x.service`,
      [c.req.param('id'), connector],
    )
    return c.json({ ok: true, reconciling: true })
  }
  const safeLog = await safeRunLog(c.req.param('id'), result.log)
  await pool.query(
    "UPDATE service_runs SET status=$1,log=$2,artifacts=$3,build_arguments=$6,cancel_requested=CASE WHEN $7 THEN cancel_requested END,finished=now() WHERE id=$4 AND connector_id=$5 AND status='running'",
    [
      result.status,
      safeLog,
      result.artifacts,
      c.req.param('id'),
      connector,
      result.build_arguments ?? null,
      result.status === 'failed' && !!result.cancelled,
    ],
  )
  return c.json({ ok: true })
})
platformWorker.post('/connectors/platform/proxy', async (c) => {
  const connector = c.get('connector')
  const report = z
    .object({
      applied: z.string().max(64).nullable(),
      error: z.string().max(500).nullable(),
      certificates: z
        .record(z.string(), z.enum(['ready', 'pending', 'error']))
        .optional(),
      skipped: z.array(z.string().max(300)).max(5000).default([]),
      certificate_details: certificateDetails.optional(),
      post_quantum: z.boolean().nullable().optional(),
    })
    .strict()
    .parse(await c.req.json())
  const routes = await proxyRoutes(pool, connector)
  const desired = routesDigest(routes)
  await pool.query(
    'INSERT INTO proxy_status(connector_id,desired,applied,error,certificates,skipped,certificate_details,post_quantum) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(connector_id) DO UPDATE SET desired=$2,applied=$3,error=$4,certificates=$5,skipped=$6,certificate_details=$7,post_quantum=$8,updated=now()',
    [
      connector,
      desired,
      report.applied,
      report.error,
      report.certificates ?? {},
      JSON.stringify(report.skipped),
      report.certificate_details ?? {},
      report.post_quantum ?? null,
    ],
  )
  const names = secureNames(routes)
  const own = await uploadedCertificates(pool, names)
  const shared = await wildcardCertificates(pool, connector, names)
  const uploaded = [
    ...own,
    ...shared.ready.filter(
      (item) => !own.some((mine) => mine.hostname === item.hostname),
    ),
  ]
  // `partial` tells the connector that it may leave out a broken route and say
  // so, `uploaded` that it may also report details of its certificates. Names
  // in `held` must never get a certificate of their own.
  return c.json({
    routes,
    desired,
    partial: true,
    uploaded,
    held: shared.held,
  })
})
const secureNames = (routes: Awaited<ReturnType<typeof proxyRoutes>>) =>
  routes
    .filter((route) => route.config.https)
    .map((route) => route.config.hostname as string)
platformWorker.post('/connectors/platform/certificate', async (c) => {
  const { hostname } = z
    .object({ hostname: z.string().max(253) })
    .strict()
    .parse(await c.req.json())
  // A server only gets the keys of names it receives visitors for.
  const names = secureNames(await proxyRoutes(pool, c.get('connector')))
  const found = names.includes(hostname)
    ? ((await certificateFor(pool, hostname)) ??
      (await wildcardCertificateFor(pool, c.get('connector'), hostname)))
    : undefined
  if (!found) throw new HTTPException(404)
  c.header('Cache-Control', 'no-store')
  return c.json(found)
})

registerRolloutRoutes(platformWorker)

platform.route('/', rolloutControls)
