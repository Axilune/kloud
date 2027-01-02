import { scopedApiUrl } from './organization-context.js'
import {
  validateGitAvailability,
  saveGitAvailability,
} from './git-availability.js'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { PoolClient } from 'pg'
import {
  branchSchema,
  repositorySchema,
  type DeploymentConfig,
  type SourceAuth,
} from '@kloud/protocol'
import { requireUser, type Env, type User } from './auth.js'
import { pool } from './db.js'
import {
  permissionTransaction,
  projectAccess,
  hasServer,
} from './permissions.js'
import { demandGitCreation, demandGitSharing } from './git-permissions.js'
import { demandService } from './service-permissions.js'
import { publicOrigin, token as newSecret } from './security.js'
import {
  parseRemote,
  remoteBranches,
  remoteSnapshot,
  scanHostKeys,
  sshKey,
} from './git-remote.js'
import { seal, unseal } from './platform-secrets.js'
import {
  providerSchema,
  providerOrigin,
  repositoryFromUrl,
  repositoryName,
  providerRequest,
  accessToken,
  appJwt,
  getRepository,
  canonicalRepository,
  repositoryFile,
  repositoryPaths,
  branchCommit,
  commitFile,
  type GitConnection,
  type Credentials,
  type Repository,
} from './git-provider.js'
import { unreachableFromGithub } from './github-reach.js'
import { suggestDockerfile } from './repository-suggestions.js'
import { detectDeployments } from './repository-detection.js'
import {
  anonymousConnection,
  demandPublicOrigin,
  isPublicSource,
  publicGitHosts,
} from './git-public.js'

type Database = Pick<PoolClient, 'query'>
const uuid = z.string().uuid()
// Plain Git servers may nest repositories in groups.
const anyRepository = repositorySchema
const branchName = branchSchema
const path = '/projects/:project/git-connections'
export const gitConnections = new Hono<Env>()
gitConnections.use('/projects/:project/git-connections*', requireUser)
/** One app that may keep using a connection of a project it came from. */
export async function exceptionFor(
  db: Database,
  project: string,
  service: string,
  id: string,
) {
  return (
    await db.query<{
      repository_id: string
      repository: string
      once: boolean
    }>(
      'SELECT repository_id,repository,once FROM git_connection_apps WHERE connection=$1 AND project=$2 AND service=$3 AND used IS NULL',
      [id, project, service],
    )
  ).rows[0]
}
async function connection(
  db: Database,
  project: string,
  id: string,
  service?: string,
) {
  const row = (
    await db.query<GitConnection>(
      `SELECT c.*, ((c.all_projects AND NOT EXISTS(SELECT 1 FROM projects p WHERE p.slug=$2 AND p.space IS NOT NULL)) OR EXISTS(SELECT 1 FROM git_connection_projects g WHERE g.connection=c.id AND g.project=$2)) AS project_access FROM git_connections c WHERE c.id=$1 AND NOT c.revoked`,
      [id, project],
    )
  ).rows[0]
  if (!row)
    throw new HTTPException(404, {
      message: 'Git connection is missing or revoked.',
    })
  providerOrigin(row.provider, row.origin)
  const exception =
    service === undefined
      ? undefined
      : await exceptionFor(db, project, service, id)
  if (
    row.owner &&
    !(
      await db.query(
        'SELECT 1 FROM users u WHERE u.id=$1 AND NOT u.disabled AND ($3::boolean OR u.admin OR EXISTS(SELECT 1 FROM memberships m WHERE m.user_id=u.id AND m.project_slug=$2))',
        [row.owner, project, !!exception],
      )
    ).rowCount
  )
    throw new HTTPException(403, {
      message:
        'The personal connection owner is disabled or no longer a project member. Select another authorized connection.',
    })
  return { ...row, exception }
}
export async function usable(
  db: Database,
  user: User,
  project: string,
  service: string,
  id: string,
) {
  await demandService(user, project, 'deploy', service, db)
  const row = await connection(db, project, id, service)
  const broad =
    row.owner === user.id ||
    row.project_access ||
    (!row.owner && hasServer(user, 'git.manage'))
  const bindings = (
    await db.query<{ repository_id: string; repository: string }>(
      'SELECT repository_id,repository FROM git_repository_bindings WHERE connection=$1 AND project=$2 AND service=$3',
      [id, project, service],
    )
  ).rows
  if (row.exception) bindings.push(row.exception)
  if (!broad && !bindings.length)
    throw new HTTPException(403, {
      message: 'This connection has not been delegated to this app.',
    })
  return { row, broad, bindings }
}
function allowed(
  access: Awaited<ReturnType<typeof usable>>,
  repository: Repository,
) {
  if (
    !access.broad &&
    !access.bindings.some((binding) => binding.repository_id === repository.id)
  )
    throw new HTTPException(403, {
      message: 'This repository has not been delegated to this app.',
    })
}
async function legacySourceAllowed(
  db: Database,
  project: string,
  service: string,
  config: DeploymentConfig,
) {
  return !!(
    await db.query(
      'SELECT 1 FROM legacy_source_grants WHERE project=$1 AND service=$2 AND repository=$3 AND connector_id=$4',
      [project, service, config.repository, config.connector_id],
    )
  ).rowCount
}
export async function validateGitSource(
  db: Database,
  user: User,
  project: string,
  service: string,
  config: DeploymentConfig,
) {
  if (isPublicSource(config)) {
    await demandService(user, project, 'deploy', service, db)
    await demandPublicOrigin(db, project, config.provider_url!, user)
    const repository = await getRepository(
      anonymousConnection(config.provider_url!),
      '',
      config.repository,
    )
    await db.query(
      'DELETE FROM legacy_source_grants WHERE project=$1 AND service=$2',
      [project, service],
    )
    config.repository_id = repository.id
    // Nobody connected this repository, so nothing announces new pushes.
    config.enabled = false
    return
  }
  if (!config.connection_id) {
    if (user.admin) {
      await db.query(
        'INSERT INTO legacy_source_grants(project,service,repository,connector_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
        [project, service, config.repository, config.connector_id],
      )
      return
    }
    if (!(await legacySourceAllowed(db, project, service, config)))
      throw new HTTPException(403, {
        message:
          'New or changed legacy connector credentials require an administrator. Select an authorized repository connection instead.',
      })
    return
  }
  const access = await usable(db, user, project, service, config.connection_id)
  const token = await accessToken(
    access.row,
    unseal(access.row.encrypted_credentials),
  )
  const repository = await getRepository(access.row, token, config.repository)
  allowed(access, repository)
  // Plain Git has no signed webhooks, so nothing could start these builds.
  if (access.row.provider === 'git') config.enabled = false
  if (
    config.repository_id !== repository.id ||
    (config.provider_url && config.provider_url !== access.row.origin)
  )
    throw new HTTPException(409, {
      message:
        'Repository identity changed. Validate and select the repository again.',
    })
  // Selecting a scoped credential explicitly retires the old broad connector-token authorization.
  await db.query(
    'DELETE FROM legacy_source_grants WHERE project=$1 AND service=$2',
    [project, service],
  )
  config.repository = repository.name
  config.provider_url = access.row.origin
  if (access.broad)
    await db.query(
      'INSERT INTO git_repository_bindings(connection,project,service,repository_id,repository) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
      [access.row.id, project, service, repository.id, repository.name],
    )
}
type HookMode = 'app' | 'automatic' | 'manual' | 'unavailable' | 'unconfigured'
/** With these, a signed push can start a deployment. */
export const hookModes = ['app', 'automatic', 'manual', 'manual-verified']

/** Adds the webhook of one app to its repository, or corrects the one it has. */
async function provideHook(
  connection: GitConnection,
  token: string,
  repository: string,
  url: string,
  secret: string,
): Promise<{ mode: HookMode; message: string | null }> {
  const github = connection.provider.startsWith('github')
  const unreachable = github && unreachableFromGithub(publicOrigin)
  if (unreachable) return { mode: 'unconfigured', message: unreachable }
  const hooks = `/repos/${repositoryName.parse(repository)}/hooks`
  try {
    // Reuse only this exact app callback; never create duplicates or alter unrelated hooks.
    let hook: { id: number } | undefined
    for (let page = 1; page <= 10; page++) {
      const found = await providerRequest(
        connection,
        token,
        `${hooks}?${github ? 'per_page' : 'limit'}=100&page=${page}`,
      )
      if (!Array.isArray(found))
        throw new HTTPException(502, {
          message: 'Unexpected webhook listing response.',
        })
      hook = found.find((item: any) => item.config?.url === url)
      if (hook || found.length < 100) break
      if (page === 10)
        throw new HTTPException(409, {
          message:
            'Review repository hooks manually before provisioning another callback.',
        })
    }
    await providerRequest(
      connection,
      token,
      `${hooks}${hook ? `/${hook.id}` : ''}`,
      {
        method: hook ? 'PATCH' : 'POST',
        body: {
          type: github ? undefined : 'gitea',
          name: github ? 'web' : undefined,
          active: true,
          events: ['push'],
          config: {
            url,
            content_type: 'json',
            secret,
            ...(github ? { insecure_ssl: '0' } : {}),
          },
        },
      },
    )
    // GitHub only says hello to a new webhook. Its answer shows that it gets through.
    if (github && hook)
      await providerRequest(connection, token, `${hooks}/${hook.id}/pings`, {
        method: 'POST',
      }).catch(() => {})
    return { mode: 'automatic', message: null }
  } catch (error) {
    if (
      !(error instanceof HTTPException) ||
      ![401, 403, 404, 422].includes(error.status)
    )
      throw error
    return {
      mode: 'manual',
      message: `The Git server did not let Kloud add the webhook (${error.status}). ${
        connection.provider === 'github_app'
          ? 'On GitHub, give the app read and write access to webhooks, accept the new permission where it is installed, and deploy again.'
          : 'Give the token write access to webhooks and deploy again.'
      } You can also add a signed push webhook yourself. Deploying by hand still works.`,
    }
  }
}

/** Takes the webhook of one app out of its repository again, if it can. */
async function removeHook(
  connection: GitConnection,
  token: string,
  repository: string,
  url: string,
) {
  const hooks = `/repos/${repositoryName.parse(repository)}/hooks`
  try {
    const found = await providerRequest(
      connection,
      token,
      `${hooks}?per_page=100`,
    )
    const hook =
      Array.isArray(found) &&
      found.find((item: any) => item.config?.url === url)
    if (hook)
      await providerRequest(connection, token, `${hooks}/${hook.id}`, {
        method: 'DELETE',
      })
    return true
  } catch (error) {
    // It does no harm: a push that arrives twice is deployed once.
    if (!(error instanceof HTTPException)) throw error
    return false
  }
}

/**
 * Whether the GitHub App itself sends its pushes to Kloud. An app that Kloud
 * made does from the start. An older one gets the address here, but only its
 * owner can subscribe it to pushes, on GitHub.
 */
async function appSendsPushes(row: GitConnection, credentials: Credentials) {
  if (row.hook_ready) return true
  if (unreachableFromGithub(publicOrigin)) return false
  const sibling = (
    await pool.query<{
      hook_id: string
      hook_ready: boolean
      encrypted_credentials: string
    }>(
      "SELECT hook_id,hook_ready,encrypted_credentials FROM git_connections WHERE provider='github_app' AND hook_id IS NOT NULL AND identity->>'app_id'=$1 ORDER BY hook_ready DESC,created LIMIT 1",
      [credentials.app_id],
    )
  ).rows[0]
  const hook = sibling?.hook_id ?? randomUUID()
  const secret =
    (sibling
      ? (unseal(sibling.encrypted_credentials) as Credentials).webhook_secret
      : credentials.webhook_secret) ?? newSecret()
  let settings: string | null = null
  if (!sibling?.hook_ready)
    try {
      const jwt = appJwt(credentials)
      const app = z
        .object({
          slug: z.string().regex(/^[A-Za-z0-9_-]+$/),
          owner: z.object({
            login: z.string().regex(/^[A-Za-z0-9_-]+$/),
            type: z.string().optional(),
          }),
        })
        .safeParse(await providerRequest(row, jwt, '/app'))
      if (app.success)
        settings = `https://github.com/${app.data.owner.type === 'Organization' ? `organizations/${app.data.owner.login}/` : ''}settings/apps/${app.data.slug}`
      const url = scopedApiUrl(publicOrigin, `/hooks/github/${hook}`)
      const now = await providerRequest(row, jwt, '/app/hook/config').catch(
        (error) => {
          if (error instanceof HTTPException && error.status === 404) return {}
          throw error
        },
      )
      // Somebody else listens to this app, so its address stays.
      if (now?.url && now.url !== url) return false
      await providerRequest(row, jwt, '/app/hook/config', {
        method: 'PATCH',
        body: { url, content_type: 'json', secret, insecure_ssl: '0' },
      })
    } catch (error) {
      if (!(error instanceof HTTPException)) throw error
      // The address can still be entered on GitHub.
    }
  // Not part of the deployment: GitHub keeps the address even if that fails, and
  // results about this connection are saved next to it.
  await pool.query(
    'UPDATE git_connections SET hook_id=$2,hook_ready=$3,hook_settings=COALESCE($4,hook_settings),encrypted_credentials=$5 WHERE id=$1',
    [
      row.id,
      hook,
      !!sibling?.hook_ready,
      settings,
      seal({ ...credentials, webhook_secret: secret }),
    ],
  )
  return !!sibling?.hook_ready
}

/** The switch of the app counts, and until it is used the saved source. */
export const wantsPushes = (
  deployment: { auto_deploy: boolean | null } | undefined,
  config: DeploymentConfig,
) => deployment?.auto_deploy ?? config.enabled

/**
 * Makes pushes reach an app that deploys on its own, without anyone asking for
 * it. Whatever goes wrong is shown with the app and never stops a deployment.
 */
export async function ensureWebhook(
  db: Database,
  project: string,
  service: string,
  config: DeploymentConfig,
): Promise<string | null> {
  const deployment = (
    await db.query(
      'SELECT id,config,auto_deploy,webhook_mode,webhook_error,webhook_secret,webhook_repository FROM deployments WHERE project=$1 AND application=$2 FOR UPDATE',
      [project, service],
    )
  ).rows[0]
  if (!deployment) return null
  const before = deployment.config as DeploymentConfig
  const same =
    before.connection_id === config.connection_id &&
    before.repository_id === config.repository_id
  let inRepository: boolean = deployment.webhook_repository && same
  const save = (mode: HookMode, message: string | null) =>
    db.query(
      'UPDATE deployments SET webhook_mode=$2,webhook_error=$3,webhook_repository=$4,webhook_checked=now(),webhook_seen=CASE WHEN $5 THEN webhook_seen END,config=config||$6::jsonb WHERE id=$1',
      [
        deployment.id,
        mode,
        message,
        inRepository,
        same,
        JSON.stringify({
          connection_id: config.connection_id,
          repository_id: config.repository_id,
          repository: config.repository,
          provider_url: config.provider_url,
        }),
      ],
    )
  if (
    !config.connection_id ||
    !config.repository_id ||
    !wantsPushes(deployment, config)
  ) {
    // What was set up for another repository says nothing about this one.
    if (!same || deployment.webhook_error) await save('unconfigured', null)
    return null
  }
  const url = scopedApiUrl(publicOrigin, `/hooks/github/${deployment.id}`)
  try {
    const row = await connection(db, project, config.connection_id, service)
    if (row.provider === 'git') return null
    const works =
      same &&
      !deployment.webhook_error &&
      hookModes.includes(deployment.webhook_mode)
    if (
      works &&
      (row.provider !== 'github_app' ||
        (deployment.webhook_mode === 'app' && !inRepository))
    )
      return null
    const credentials = unseal(row.encrypted_credentials) as Credentials
    const app =
      row.provider === 'github_app' && (await appSendsPushes(row, credentials))
    if (works && !app) return null
    const token = await accessToken(row, credentials)
    if (
      deployment.webhook_repository &&
      before.connection_id === row.id &&
      (app || !same) &&
      (await removeHook(row, token, before.repository, url))
    )
      inRepository = false
    if (app) {
      await save('app', null)
      return null
    }
    const { mode, message } = await provideHook(
      row,
      token,
      config.repository,
      url,
      deployment.webhook_secret,
    )
    inRepository ||= mode === 'automatic'
    await save(mode, message)
    return message
  } catch (error) {
    if (!(error instanceof HTTPException)) throw error
    const message = `Kloud could not add the webhook. ${error.message} It tries again at the next deployment.`
    await save('unconfigured', message)
    return message
  }
}
export async function autoDeployAvailable(
  db: Database,
  project: string,
  service: string,
  config: DeploymentConfig,
) {
  const row = (
    await db.query(
      'SELECT webhook_mode,auto_deploy,config FROM deployments WHERE project=$1 AND application=$2',
      [project, service],
    )
  ).rows[0]
  if (!wantsPushes(row, config)) return false
  if (!config.connection_id) return !isPublicSource(config)
  return (
    !!row &&
    row.config.connection_id === config.connection_id &&
    row.config.repository_id === config.repository_id &&
    hookModes.includes(row.webhook_mode)
  )
}
export async function resolveGitSource(
  db: Database,
  project: string,
  service: string,
  config: DeploymentConfig,
): Promise<SourceAuth | undefined> {
  if (isPublicSource(config)) {
    await demandPublicOrigin(db, project, config.provider_url!)
    // Naming the address keeps the server's own GitHub token out of it.
    return { url: `${config.provider_url}/${config.repository}.git` }
  }
  if (!config.connection_id) {
    if (!(await legacySourceAllowed(db, project, service, config)))
      throw new HTTPException(403, {
        message:
          'Legacy source authorization was removed. Select an authorized repository connection.',
      })
    return undefined
  }
  const row = await connection(db, project, config.connection_id, service)
  if (
    row.exception?.repository_id !== config.repository_id &&
    !(
      await db.query(
        'SELECT 1 FROM git_repository_bindings WHERE connection=$1 AND project=$2 AND service=$3 AND repository_id=$4',
        [row.id, project, service, config.repository_id],
      )
    ).rowCount
  )
    throw new HTTPException(403, {
      message:
        'Repository delegation was revoked. Select an authorized connection before deployment.',
    })
  const credentials = unseal(row.encrypted_credentials) as Credentials
  const token = await accessToken(row, credentials)
  const repository = await getRepository(row, token, config.repository, true)
  if (
    repository.id !== config.repository_id ||
    (config.provider_url && config.provider_url !== row.origin)
  )
    throw new HTTPException(409, {
      message: 'Repository identity no longer matches the saved deployment.',
    })
  if (row.origin.startsWith('ssh://'))
    return {
      token: credentials.private_key!,
      url: `${repository.url}.git`,
      known_hosts: credentials.known_hosts,
    }
  return {
    ...(row.provider === 'git'
      ? credentials.token
        ? { token: credentials.token }
        : {}
      : { token }),
    url: `${repository.url}.git`,
    username: credentials.username,
  }
}

/** Newest commit on the configured branch, for deploying without naming one. */
export async function latestCommit(
  db: Database,
  project: string,
  config: DeploymentConfig,
  service: string,
) {
  if (isPublicSource(config)) {
    await demandPublicOrigin(db, project, config.provider_url!)
    return branchCommit(
      anonymousConnection(config.provider_url!),
      '',
      config.repository,
      config.branch,
    )
  }
  if (!config.connection_id) return null
  const row = await connection(db, project, config.connection_id, service)
  const token = await accessToken(row, unseal(row.encrypted_credentials))
  return branchCommit(row, token, config.repository, config.branch)
}

/** The connections this person may choose for an app. */
export async function visibleConnections(
  db: Database,
  user: User,
  project: string,
  service: string,
) {
  const kept =
    'EXISTS(SELECT 1 FROM git_connection_apps k WHERE k.connection=c.id AND k.project=$1 AND k.service=$4 AND k.used IS NULL)'
  return (
    await db.query(
      `SELECT c.id,c.name,c.provider,c.origin,c.owner,c.identity,c.created,
      CASE WHEN c.owner=$2 THEN ARRAY(SELECT g.project FROM git_connection_projects g WHERE g.connection=c.id ORDER BY g.project) END AS shared_projects
      FROM git_connections c
    WHERE NOT c.revoked AND (c.owner=$2 OR (c.owner IS NULL AND ($3 OR (c.all_projects AND NOT EXISTS(SELECT 1 FROM projects p WHERE p.slug=$1 AND p.space IS NOT NULL)))) OR EXISTS(SELECT 1 FROM git_connection_projects g WHERE g.connection=c.id AND g.project=$1) OR EXISTS(SELECT 1 FROM git_repository_bindings b WHERE b.connection=c.id AND b.project=$1 AND b.service=$4) OR ${kept})
    AND (c.owner IS NULL OR EXISTS(SELECT 1 FROM users u WHERE u.id=c.owner AND NOT u.disabled AND (u.admin OR ${kept} OR EXISTS(SELECT 1 FROM memberships m WHERE m.user_id=u.id AND m.project_slug=$1)))) ORDER BY c.name,c.id`,
      [project, user.id, hasServer(user, 'git.manage'), service],
    )
  ).rows
}
gitConnections.get(path, async (c) => {
  const project = c.req.param('project')
  const service = z.string().min(1).parse(c.req.query('service'))
  await demandService(c.get('user'), project, 'deploy', service)
  return c.json(await visibleConnections(pool, c.get('user'), project, service))
})
gitConnections.post(path, async (c) => {
  const body = z
    .object({
      name: z.string().trim().min(1).max(100),
      provider: providerSchema,
      origin: z.string().optional(),
      url: z.string().max(5000).optional(),
      scope: z.enum(['personal', 'shared']).default('personal'),
      service: z.string().min(1).optional(),
      project_access: z.boolean().default(false),
      all_projects: z.boolean().default(false),
      available_projects: z
        .array(z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/))
        .max(1000)
        .optional(),
      token: z.string().min(1).max(4096).optional(),
      username: z
        .string()
        .regex(/^[A-Za-z0-9_.-]+$/)
        .max(100)
        .optional(),
      app_id: z.string().regex(/^\d+$/).optional(),
      private_key: z.string().max(16000).optional(),
      installation_id: z.number().int().positive().optional(),
    })
    .strict()
    .parse(await c.req.json())
  const result = await permissionTransaction(
    c.get('user'),
    async (db, actor) => {
      await demandGitCreation(db, actor, c.req.param('project'), body.service)
      const availability = await validateGitAvailability(
        db,
        actor,
        body.scope,
        c.req.param('project'),
        body.project_access,
        body.available_projects,
        body.all_projects,
      )
      const remote =
        body.provider === 'git' ? parseRemote(body.url ?? '') : undefined
      const address = remote?.origin ?? body.origin
      // This API opens the address, so a space cannot point it at a private one.
      if (
        !hasServer(actor, 'git.create') &&
        address &&
        !publicGitHosts.includes(new URL(address).hostname)
      )
        throw new HTTPException(403, {
          message: `Use a repository on ${publicGitHosts.join(', ')}`,
        })
      const key = remote?.ssh ? await sshKey(body.private_key) : undefined
      const host = remote?.ssh ? await scanHostKeys(remote.origin) : undefined
      const origin = providerOrigin(
        body.provider,
        remote?.origin ?? body.origin,
      )
      const credentials: Credentials = remote
        ? key
          ? { private_key: key.private_key, known_hosts: host!.known_hosts }
          : { token: remote.token, username: remote.username }
        : body.provider === 'github_app'
          ? {
              app_id: body.app_id,
              private_key: body.private_key,
              installation_id: body.installation_id,
            }
          : { token: body.token, username: body.username }
      if (
        body.provider === 'github_app'
          ? !credentials.app_id ||
            !credentials.private_key ||
            !credentials.installation_id
          : !remote && !credentials.token
      )
        throw new HTTPException(400, {
          message: 'Supply the selected provider’s required credentials.',
        })
      if (!remote && !body.provider.startsWith('github') && !body.username)
        throw new HTTPException(400, {
          message:
            'Provide the token owner’s username for HTTPS Git authentication.',
        })
      const row: GitConnection = {
        id: randomUUID(),
        provider: body.provider,
        origin,
        owner: body.scope === 'personal' ? actor.id : null,
        encrypted_credentials: seal(credentials),
      }
      let identity: unknown = key
        ? { public_key: key.public_key, host_keys: host!.fingerprints }
        : {}
      // PAT direct URL flow deliberately does not call /user or repository listing.
      if (body.provider === 'github_app') {
        const installation = await providerRequest(
          row,
          appJwt(credentials),
          `/app/installations/${credentials.installation_id}`,
        )
        identity = {
          installation_id: installation.id,
          account: installation.account?.login,
          account_id: installation.account?.id,
          app_id: credentials.app_id,
        }
        await accessToken(row, credentials)
      }
      await db.query(
        'INSERT INTO git_connections(id,project,name,provider,origin,owner,encrypted_credentials,identity,project_access) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [
          row.id,
          c.req.param('project'),
          body.name,
          row.provider,
          row.origin,
          row.owner,
          row.encrypted_credentials,
          identity,
          false,
        ],
      )
      await saveGitAvailability(db, row.id, availability)
      return {
        id: row.id,
        ...(remote ? { url: `${origin}/${remote.repository}` } : {}),
        // Shown so it can be registered as a deploy key. It is not a secret.
        ...(key ? { public_key: key.public_key } : {}),
      }
    },
  )
  return c.json(result, 201)
})
gitConnections.delete(`${path}/:id`, async (c) => {
  await permissionTransaction(c.get('user'), async (db, actor) => {
    await projectAccess(actor, c.req.param('project'), db)
    const row = await connection(
      db,
      c.req.param('project'),
      uuid.parse(c.req.param('id')),
    )
    if (row.owner ? row.owner !== actor.id : !hasServer(actor, 'git.manage'))
      throw new HTTPException(403)
    await db.query('UPDATE git_connections SET revoked=true WHERE id=$1', [
      row.id,
    ])
  })
  return c.json({ revoked: true })
})
gitConnections.post(`${path}/:id/repository`, async (c) => {
  const body = z
    .object({ service: z.string().min(1), url: z.string().max(500) })
    .strict()
    .parse(await c.req.json())
  const result = await permissionTransaction(
    c.get('user'),
    async (db, actor) => {
      const access = await usable(
        db,
        actor,
        c.req.param('project'),
        body.service,
        uuid.parse(c.req.param('id')),
      )
      const token = await accessToken(
        access.row,
        unseal(access.row.encrypted_credentials),
      )
      const repository = await getRepository(
        access.row,
        token,
        repositoryFromUrl(body.url, access.row.origin, access.row.provider),
      )
      allowed(access, repository)
      return repository
    },
  )
  return c.json(result)
})
gitConnections.get(`${path}/:id/repositories`, async (c) => {
  const service = z.string().min(1).parse(c.req.query('service'))
  const page = z.coerce
    .number()
    .int()
    .min(1)
    .max(10000)
    .parse(c.req.query('page') ?? 1)
  const search = (c.req.query('q') ?? '').slice(0, 200).toLowerCase()
  const result = await permissionTransaction(
    c.get('user'),
    async (db, actor) => {
      const access = await usable(
        db,
        actor,
        c.req.param('project'),
        service,
        uuid.parse(c.req.param('id')),
      )
      const token = await accessToken(
        access.row,
        unseal(access.row.encrypted_credentials),
      )
      if (access.row.provider === 'git')
        throw new HTTPException(400, {
          message: 'Enter the repository address for this connection.',
        })
      const endpoint =
        access.row.provider === 'github_app'
          ? `/installation/repositories?per_page=100&page=${page}`
          : `/user/repos?${access.row.provider === 'github' ? 'per_page' : 'limit'}=100&page=${page}`
      const data = await providerRequest(access.row, token, endpoint)
      const raw =
        access.row.provider === 'github_app' ? data.repositories : data
      if (!Array.isArray(raw))
        throw new HTTPException(502, {
          message: 'Unexpected repository listing response.',
        })
      const repositories = raw
        .map((repo) => canonicalRepository(repo, access.row.origin))
        .filter(
          (repo) =>
            (access.broad ||
              access.bindings.some(
                (binding) => binding.repository_id === repo.id,
              )) &&
            repo.name.toLowerCase().includes(search),
        )
      return { repositories, next_page: raw.length === 100 ? page + 1 : null }
    },
  )
  return c.json(result)
})
async function branchPage(
  row: GitConnection,
  token: string,
  name: string,
  page: number,
) {
  if (row.provider === 'git')
    return {
      branches: (await remoteBranches(row, name)).branches,
      next_page: null,
    }
  const branches = z
    .array(
      z.object({
        name: z.string(),
        commit: z.object({
          sha: z.string().optional(),
          id: z.string().optional(),
        }),
      }),
    )
    .parse(
      await providerRequest(
        row,
        token,
        `/repos/${name}/branches?${row.provider.startsWith('github') ? 'per_page' : 'limit'}=100&page=${page}`,
      ),
    )
  return {
    branches: branches.map((branch) => ({
      name: branch.name,
      commit: z.string().parse(branch.commit.sha ?? branch.commit.id),
    })),
    next_page: branches.length === 100 ? page + 1 : null,
  }
}
export async function listBranches(
  row: GitConnection,
  token: string,
  name: string,
) {
  const all: { name: string; commit: string }[] = []
  for (let page: number | null = 1; page && page <= 10;) {
    const result: Awaited<ReturnType<typeof branchPage>> = await branchPage(
      row,
      token,
      name,
      page,
    )
    all.push(...result.branches)
    page = result.next_page
  }
  return all
}
gitConnections.get(`${path}/:id/branches`, async (c) => {
  const service = z.string().min(1).parse(c.req.query('service'))
  const name = anyRepository.parse(c.req.query('repository'))
  const page = z.coerce
    .number()
    .int()
    .min(1)
    .max(10000)
    .parse(c.req.query('page') ?? 1)
  return c.json(
    await permissionTransaction(c.get('user'), async (db, actor) => {
      const access = await usable(
        db,
        actor,
        c.req.param('project'),
        service,
        uuid.parse(c.req.param('id')),
      )
      const token = await accessToken(
        access.row,
        unseal(access.row.encrypted_credentials),
      )
      allowed(access, await getRepository(access.row, token, name))
      return branchPage(access.row, token, name, page)
    }),
  )
})
gitConnections.put(`${path}/:id/delegations`, async (c) => {
  const body = z
    .object({
      service: z.string().min(1),
      repositories: z.array(anyRepository).max(100),
    })
    .strict()
    .parse(await c.req.json())
  await permissionTransaction(c.get('user'), async (db, actor) => {
    const access = await usable(
      db,
      actor,
      c.req.param('project'),
      body.service,
      uuid.parse(c.req.param('id')),
    )
    if (
      access.row.owner
        ? access.row.owner !== actor.id
        : !hasServer(actor, 'git.manage')
    )
      throw new HTTPException(403, {
        message:
          'Only the connection owner or shared-connection administrator can change delegation.',
      })
    const token = await accessToken(
      access.row,
      unseal(access.row.encrypted_credentials),
    )
    const repositories = await Promise.all(
      body.repositories.map((name) => getRepository(access.row, token, name)),
    )
    await db.query(
      'DELETE FROM git_repository_bindings WHERE connection=$1 AND project=$2 AND service=$3',
      [access.row.id, c.req.param('project'), body.service],
    )
    for (const repo of repositories)
      await db.query(
        'INSERT INTO git_repository_bindings(connection,project,service,repository_id,repository) VALUES($1,$2,$3,$4,$5)',
        [
          access.row.id,
          c.req.param('project'),
          body.service,
          repo.id,
          repo.name,
        ],
      )
  })
  return c.json({ saved: true })
})
// The person who created a personal connection chooses which of their projects
// may use it. Shared connections are managed under Administration instead.
gitConnections.put(`${path}/:id/sharing`, async (c) => {
  const id = uuid.parse(c.req.param('id'))
  const body = z
    .object({ projects: z.array(z.string().min(1).max(100)).max(1000) })
    .strict()
    .parse(await c.req.json())
  const projects = [...new Set(body.projects)]
  await permissionTransaction(c.get('user'), async (db, actor) => {
    const row = (
      await db.query(
        'SELECT owner FROM git_connections WHERE id=$1 AND NOT revoked FOR UPDATE',
        [id],
      )
    ).rows[0]
    if (!row || row.owner !== actor.id)
      throw new HTTPException(403, {
        message: 'Only the person who created this connection can share it.',
      })
    const current = (
      await db.query(
        'SELECT project FROM git_connection_projects WHERE connection=$1',
        [id],
      )
    ).rows.map((item) => item.project)
    for (const project of projects)
      if (!current.includes(project)) await projectAccess(actor, project, db)
    await saveGitAvailability(db, id, {
      all_projects: false,
      available_projects: projects,
    })
  })
  return c.json({ saved: true })
})
/**
 * How a branch can be deployed. `link` is the folder or file that a pasted
 * link points at, and takes the place of the app root.
 */
export async function inspectRepository(
  row: GitConnection,
  token: string,
  repository: string,
  branch: string,
  options: {
    app_root?: string
    context?: string
    build_file?: string
    link?: string
  } = {},
) {
  const link = options.link || undefined
  const parent = link?.includes('/')
    ? link.slice(0, link.lastIndexOf('/'))
    : '.'
  const roots = link ? [link, parent] : [options.app_root ?? '.']
  const wanted = [
    ...new Set([
      'package.json',
      'pnpm-workspace.yaml',
      'pnpm-lock.yaml',
      'package-lock.json',
      ...roots.flatMap((root) => {
        const prefix = root === '.' ? '' : `${root}/`
        return [
          `${prefix}package.json`,
          `${prefix}pnpm-lock.yaml`,
          `${prefix}package-lock.json`,
          ...(link ? [`${prefix}Dockerfile`] : []),
        ]
      }),
      ...(link ? [link] : [options.build_file ?? 'Dockerfile']),
    ]),
  ]
  const read = async () => {
    if (row.provider === 'git')
      return remoteSnapshot(row, repository, branch, wanted)
    const commit = await branchCommit(row, token, repository, branch)
    const ref = commit ?? branch
    const tree = await repositoryPaths(row, token, repository, ref)
    const files: Record<string, string | null> = Object.fromEntries(
      await Promise.all(
        wanted.map(async (path) => [
          path,
          await repositoryFile(row, token, repository, path, ref),
        ]),
      ),
    )
    return { commit, tree, files }
  }
  const { commit, tree, files } = await read()
  const isFile = !!link && tree.includes(link)
  if (link && !isFile && !tree.some((path) => path.startsWith(`${link}/`)))
    throw new HTTPException(422, {
      message: 'The folder in this link does not exist on that branch.',
    })
  const root = link ? (isFile ? parent : link) : (options.app_root ?? '.')
  const context = link ? root : (options.context ?? '.')
  const definition =
    isFile && /(?:^|\/)[^/]*(?:Dockerfile|compose)[^/]*$/.test(link!)
  const build_file = link
    ? definition
      ? link
      : `${root === '.' ? '' : `${root}/`}Dockerfile`
    : (options.build_file ?? 'Dockerfile')
  const detected = detectDeployments(tree, files, root)
  // What the link points at comes before the rest of the repository.
  const near = (item: (typeof detected)[number]) =>
    definition
      ? item.build_file === link && item.kind !== 'static'
      : item.app_root === root
  return {
    ...suggestDockerfile(files, root, context),
    options: link
      ? [...detected.filter(near), ...detected.filter((item) => !near(item))]
      : detected,
    commit,
    build_file,
    committed: files[build_file] != null,
    app_root: root,
    context,
    message:
      files[build_file] == null
        ? `${build_file} is not in the repository yet.`
        : 'The selected ref contains the configured build file.',
  }
}
gitConnections.post(`${path}/:id/inspect`, async (c) => {
  const relative = z
    .string()
    .max(256)
    .refine(
      (value) =>
        value === '.' ||
        (/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(value) &&
          !value.split('/').some((part) => part === '..' || part === '.')),
    )
  const body = z
    .object({
      service: z.string().min(1),
      repository: anyRepository,
      ref: branchName,
      app_root: relative.default('.'),
      context: relative.default('.'),
      build_file: relative.default('Dockerfile'),
    })
    .strict()
    .parse(await c.req.json())
  return c.json(
    await permissionTransaction(c.get('user'), async (db, actor) => {
      const access = await usable(
        db,
        actor,
        c.req.param('project'),
        body.service,
        uuid.parse(c.req.param('id')),
      )
      const token = await accessToken(
        access.row,
        unseal(access.row.encrypted_credentials),
      )
      allowed(access, await getRepository(access.row, token, body.repository))
      return inspectRepository(
        access.row,
        token,
        body.repository,
        body.ref,
        body,
      )
    }),
  )
})

// Writing uses the credential of the person who saved it, so deployers who only
// borrow a connection cannot commit with it.
gitConnections.post(`${path}/:id/dockerfile`, async (c) => {
  const body = z
    .object({
      service: z.string().min(1),
      repository: anyRepository,
      branch: branchName,
      path: z
        .string()
        .max(256)
        .regex(/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/)
        .refine(
          (value) =>
            !value
              .split('/')
              .some((part) => ['.', '..', '.git'].includes(part.toLowerCase())),
        ),
      content: z.string().min(1).max(32768),
    })
    .strict()
    .parse(await c.req.json())
  return c.json(
    await permissionTransaction(c.get('user'), async (db, actor) => {
      const access = await usable(
        db,
        actor,
        c.req.param('project'),
        body.service,
        uuid.parse(c.req.param('id')),
      )
      if (
        access.row.owner
          ? access.row.owner !== actor.id
          : !hasServer(actor, 'git.manage')
      )
        throw new HTTPException(403, {
          message:
            'Only the person who owns this connection can commit with it. Copy the file, or use it for this service without committing.',
        })
      const token = await accessToken(
        access.row,
        unseal(access.row.encrypted_credentials),
      )
      allowed(access, await getRepository(access.row, token, body.repository))
      return {
        commit: await commitFile(
          access.row,
          token,
          body.repository,
          body.branch,
          body.path,
          body.content,
        ),
      }
    }),
    201,
  )
})

gitConnections.post(`${path}/:id/webhook`, async (c) => {
  const body = z
    .object({
      service: z.string().min(1),
      repository: anyRepository,
      mode: z.enum(['automatic', 'manual', 'unavailable']).default('automatic'),
    })
    .strict()
    .parse(await c.req.json())
  return c.json(
    await permissionTransaction(c.get('user'), async (db, actor) => {
      const access = await usable(
        db,
        actor,
        c.req.param('project'),
        body.service,
        uuid.parse(c.req.param('id')),
      )
      const token = await accessToken(
        access.row,
        unseal(access.row.encrypted_credentials),
      )
      if (access.row.provider === 'git' && body.mode !== 'unavailable')
        throw new HTTPException(400, {
          message:
            'Repositories added by address or SSH key are deployed manually.',
        })
      const repository = await getRepository(access.row, token, body.repository)
      allowed(access, repository)
      const deployment = (
        await db.query(
          'SELECT id,config,webhook_secret,service_revision,auto_deploy FROM deployments WHERE project=$1 AND application=$2 FOR UPDATE',
          [c.req.param('project'), body.service],
        )
      ).rows[0]
      if (
        !deployment ||
        deployment.config.repository !== repository.name ||
        deployment.config.connection_id !== access.row.id
      )
        throw new HTTPException(409, {
          message:
            'Save this repository as the app source before configuring its webhook.',
        })
      const url = scopedApiUrl(publicOrigin, `/hooks/github/${deployment.id}`)
      let mode: HookMode = body.mode
      let message: string | null = null
      if (mode === 'automatic')
        ({ mode, message } = await provideHook(
          access.row,
          token,
          repository.name,
          url,
          deployment.webhook_secret,
        ))
      let requested = false
      if (deployment.service_revision && hookModes.includes(mode)) {
        const revision = (
          await db.query(
            'SELECT encrypted_config FROM service_revisions WHERE id=$1',
            [deployment.service_revision],
          )
        ).rows[0]
        const desired = revision ? unseal(revision.encrypted_config) : null
        requested =
          desired?.source?.type === 'github' &&
          desired.source.config.connection_id === access.row.id &&
          desired.source.config.repository_id === repository.id &&
          wantsPushes(deployment, desired.source.config)
      }
      await db.query(
        "UPDATE deployments SET webhook_mode=$1,webhook_error=$2,webhook_repository=webhook_repository OR $1='automatic',webhook_checked=now(),auto_deploy=CASE WHEN $5 THEN false ELSE auto_deploy END,config=jsonb_set(config,'{enabled}',$4::jsonb) WHERE id=$3",
        [
          mode,
          message,
          deployment.id,
          JSON.stringify(Boolean(requested)),
          body.mode === 'unavailable',
        ],
      )
      return {
        mode,
        url,
        message,
        instructions:
          mode === 'manual'
            ? 'In the repository webhook settings, add this URL, JSON content type, push events, and a signing secret generated in the app webhook panel. Keep TLS verification enabled. If neither you nor the token can configure hooks, select manual deployments only.'
            : mode !== 'automatic'
              ? 'Automatic deployment is unavailable; use manual deployment. Kloud does not poll the repository.'
              : 'The provider webhook was created. Signed pushes to the configured branch can deploy after deployment setup is completed.',
      }
    }),
  )
})

gitConnections.get(`${path}/legacy/authorizations`, async (c) => {
  const service = z.string().min(1).max(100).parse(c.req.query('service'))
  if (!c.get('user').admin)
    throw new HTTPException(403, {
      message: 'Organization administrator permission required.',
    })
  await projectAccess(c.get('user'), c.req.param('project'))
  return c.json(
    (
      await pool.query(
        'SELECT repository,connector_id FROM legacy_source_grants WHERE project=$1 AND service=$2 ORDER BY repository,connector_id',
        [c.req.param('project'), service],
      )
    ).rows,
  )
})
gitConnections.delete(`${path}/legacy/authorization`, async (c) => {
  const body = z
    .object({
      service: z.string().min(1).max(100),
      repository: repositoryName,
      connector_id: uuid,
    })
    .strict()
    .parse(await c.req.json())
  await permissionTransaction(c.get('user'), async (db, actor) => {
    if (!actor.admin)
      throw new HTTPException(403, {
        message:
          'Only server administrators revoke legacy connector-source authorization.',
      })
    await projectAccess(actor, c.req.param('project'), db)
    await db.query(
      'DELETE FROM legacy_source_grants WHERE project=$1 AND service=$2 AND repository=$3 AND connector_id=$4',
      [
        c.req.param('project'),
        body.service,
        body.repository,
        body.connector_id,
      ],
    )
  })
  return c.json({ revoked: true })
})
