/** Everything on the Integrations page: saved Git accounts and Cloudflare. */
import { nameOf } from './account-names.js'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { requireUser, type Env, type User } from './auth.js'
import { releaseProviderTunnels } from './cloudflare-provider.js'
import { ConnectionProblem, noted } from './connection-health.js'
import { pool } from './db.js'
import { dnsName } from './dns-permissions.js'
import { wholeZone } from './domain-sharing.js'
import {
  CloudflareDns,
  decryptDnsToken,
  encryptDnsToken,
} from './dns-provider.js'
import { saveGitAvailability } from './git-availability.js'
import { canConnectGit, demandGitCreation } from './git-permissions.js'
import {
  accessToken,
  getRepository,
  providerOrigin,
  providerRequest,
  repositoryFromUrl,
  type Credentials,
  type GitConnection,
} from './git-provider.js'
import { publicGitHosts } from './git-public.js'
import {
  fingerprint,
  parseRemote,
  scanHostKeys,
  sshKey,
  sshSignIn,
} from './git-remote.js'
import {
  demandProjectAdmin,
  demandServer,
  hasServer,
  permissionTransaction,
  projectAccess,
} from './permissions.js'
import { seal, unseal } from './platform-secrets.js'
import { serviceAccess } from './service-permissions.js'

type Database = Pick<PoolClient, 'query'>
export const integrations = new Hono<Env>()
integrations.use('/integrations', requireUser)
integrations.use('/integrations/*', requireUser)

const uuid = z.string().uuid()
const name = z.string().trim().min(1).max(100)
const secret = z.string().trim().min(1).max(4096)
const privateKey = z.string().min(1).max(16000)
const slugs = z.array(z.string().min(1).max(100)).max(1000)
/** Only the person, chosen projects, or every project outside a space. */
const who = z.discriminatedUnion('type', [
  z.object({ type: z.literal('me') }).strict(),
  z.object({ type: z.literal('projects'), projects: slugs.min(1) }).strict(),
  z.object({ type: z.literal('all') }).strict(),
])
type Who = z.infer<typeof who>

const refuse = (status: 400 | 403 | 404 | 409 | 422, message: string) =>
  new HTTPException(status, { message })
const missing = () => refuse(404, 'This connection was removed.')

// ---- The page

async function projectsOf(user: User) {
  return (
    await pool.query<{
      slug: string
      name: string
      standalone: boolean
      space: string | null
      manage: boolean
    }>(
      `SELECT p.slug,p.name,p.standalone,s.name AS space,($2::boolean OR m.role='admin') AS manage
       FROM projects p LEFT JOIN spaces s ON s.id=p.space LEFT JOIN memberships m ON m.project_slug=p.slug AND m.user_id=$1
       WHERE $2::boolean OR m.user_id IS NOT NULL ORDER BY p.standalone,p.name,p.slug`,
      [user.id, hasServer(user, 'projects.manage')],
    )
  ).rows
}

integrations.get('/integrations', async (c) => {
  const user = c.get('user')
  const sharesGit = hasServer(user, 'git.manage'),
    sharesDns = hasServer(user, 'dns.manage')
  const projects = await projectsOf(user)
  const managed = projects.filter((item) => item.manage).map((p) => p.slug)
  const git = (
    await pool.query(
      `SELECT c.id,c.name,c.provider,c.origin,c.owner=$1 AS mine,${nameOf('c.owner')} AS owner,c.identity,c.checked,c.problem,c.problem_since,c.all_projects,
        ARRAY(SELECT g.project FROM git_connection_projects g WHERE g.connection=c.id ORDER BY g.project) AS projects,
        COALESCE((SELECT json_agg(json_build_object('project',s.project_slug,'slug',s.slug,'name',s.name) ORDER BY s.name) FROM deployments d
          JOIN services s ON s.project_slug=d.project AND s.slug=d.application WHERE d.config->>'connection_id'=c.id::text),'[]') AS apps
       FROM git_connections c LEFT JOIN users u ON u.id=c.owner WHERE NOT c.revoked AND (c.owner=$1 OR $2::boolean) ORDER BY c.problem IS NULL,c.created`,
      [user.id, sharesGit],
    )
  ).rows
  const access = new Map<string, Awaited<ReturnType<typeof serviceAccess>>>()
  const mayRead = async (app: { project: string; slug: string }) => {
    if (!projects.some((item) => item.slug === app.project)) return false
    if (!access.has(app.project))
      access.set(app.project, await serviceAccess(user, app.project))
    return access.get(app.project)!.allows('read', app.slug)
  }
  const dns = (
    await pool.query(
      `SELECT p.id,p.name,p.owner_project,p.enabled,p.all_projects,p.checked,p.problem,p.problem_since,
        ARRAY(SELECT z.name FROM dns_zones z WHERE z.provider_id=p.id ORDER BY z.name) AS zones,
        ARRAY(SELECT DISTINCT d.project_slug FROM dns_delegations d JOIN dns_zones z ON z.id=d.zone_id WHERE z.provider_id=p.id ORDER BY 1) AS projects
       FROM dns_providers p WHERE (p.owner_project IS NULL AND $1::boolean) OR p.owner_project=ANY($2::text[]) ORDER BY p.problem IS NULL,p.created,p.name`,
      [sharesDns, managed],
    )
  ).rows
  return c.json({
    can: {
      connect: await canConnectGit(pool, user),
      any_server: hasServer(user, 'git.create'),
      share_all: sharesGit,
      domains: sharesDns ? 'shared' : managed.length ? 'project' : 'none',
    },
    projects,
    git: await Promise.all(
      git.map(async ({ identity, apps, mine, ...row }) => {
        const shown = []
        for (const app of apps) if (await mayRead(app)) shown.push(app)
        return {
          ...row,
          mine: !!mine,
          account: identity.account,
          // Where the repositories of this GitHub App are chosen.
          manage_url:
            identity.slug && identity.installation_id
              ? `https://github.com/apps/${identity.slug}/installations/new`
              : undefined,
          public_key: identity.public_key,
          fingerprint: identity.public_key && fingerprint(identity.public_key),
          host_keys: identity.host_keys,
          apps: shown,
          other_apps: apps.length - shown.length,
        }
      }),
    ),
    dns,
  })
})

// ---- Git

/** Where a typed server is, as the address that credentials belong to. */
function serverOrigin(kind: 'forgejo' | 'ssh' | 'http', raw: string) {
  const value = raw.trim().replace(/\/+$/, '')
  if (kind !== 'ssh') {
    const url = URL.parse(
      /^[a-z]+:\/\//i.test(value) ? value : `https://${value}`,
    )
    if (url?.protocol !== 'https:')
      throw refuse(
        400,
        'Enter the address of the server, starting with https://.',
      )
    return kind === 'forgejo'
      ? providerOrigin('forgejo', url.origin)
      : url.origin
  }
  // A pasted repository link names the server as well.
  const host = value
    .replace(/^ssh:\/\//i, '')
    .replace(/^https:\/\//i, '')
    .replace(/^([^/]*@)?([^/:]+):(?!\d+(?:\/|$)).*$/, '$1$2')
    .replace(/\/.*$/, '')
  return parseRemote(
    `ssh://${host.includes('@') ? host : `git@${host}`}/owner/repository`,
  ).origin
}

/** The repository of a link, which has to be on the server of a connection. */
function repositoryOn(
  row: Pick<GitConnection, 'provider' | 'origin'>,
  raw: string,
) {
  const link = raw.trim()
  if (row.provider !== 'git')
    return repositoryFromUrl(link, row.origin, row.provider)
  const remote = parseRemote(
    /^[\w.-]+(?:\/[\w.-]+)+$/.test(link) && !/^[^/]+\.[^/]+\//.test(link)
      ? `${row.origin}/${link}`
      : link,
  )
  if (new URL(remote.origin).hostname !== new URL(row.origin).hostname)
    throw refuse(
      400,
      `This connection is for ${new URL(row.origin).hostname}. Paste a repository from there.`,
    )
  return remote.repository
}

/** Signs in with a connection, and opens a repository when one is given. */
async function tryGit(row: GitConnection, repository?: string, known = false) {
  const credentials = unseal(row.encrypted_credentials) as Credentials
  if (repository) {
    const token = await accessToken(row, credentials)
    await getRepository(row, token, repository, known)
    return
  }
  await noted('git', row.id, async () => {
    if (row.provider === 'github_app') return accessToken(row, credentials)
    if (row.origin.startsWith('ssh://')) return sshSignIn(row)
    if (row.provider === 'git')
      throw refuse(422, 'Paste the link of a repository to test this with.')
    return providerRequest(row, credentials.token!, '/user').catch((error) => {
      // A token can be limited to repositories. The server still knows it.
      if (!(error instanceof ConnectionProblem) || error.kind !== 'repository')
        throw error
    })
  })
}

async function demandHost(actor: User, origin: string) {
  if (
    !hasServer(actor, 'git.create') &&
    !publicGitHosts.includes(new URL(origin).hostname)
  )
    throw refuse(403, `Use ${publicGitHosts.join(', ')}.`)
}

async function saveWho(
  db: Database,
  actor: User,
  row: { id: string; owner: string | null },
  choice: Who,
) {
  const shares = hasServer(actor, 'git.manage')
  if (row.owner ? row.owner !== actor.id : !shares)
    throw refuse(403, 'Only the person who added this can choose who uses it.')
  if (choice.type === 'all' && !shares)
    throw refuse(403, 'Only an administrator can share this with all projects.')
  const projects =
    choice.type === 'projects' ? [...new Set(choice.projects)] : []
  for (const project of projects) await projectAccess(actor, project, db)
  // Shared with everyone, it no longer depends on one person's account.
  const owner =
    choice.type === 'all' ? null : choice.type === 'me' ? actor.id : row.owner
  await db.query(
    'UPDATE git_connections SET owner=$2,all_projects=false,project_access=false WHERE id=$1',
    [row.id, owner],
  )
  await saveGitAvailability(db, row.id, {
    all_projects: choice.type === 'all',
    available_projects: projects,
  })
}

integrations.post('/integrations/git', async (c) => {
  const user = c.get('user')
  const shared = { name, who }
  const body = z
    .discriminatedUnion('kind', [
      z
        .object({ kind: z.literal('github'), token: secret, ...shared })
        .strict(),
      z
        .object({
          kind: z.enum(['forgejo', 'http']),
          host: z.string().min(1).max(500),
          username: z.string().trim().min(1).max(200),
          token: secret,
          repository: z.string().trim().min(1).max(2000).optional(),
          ...shared,
        })
        .strict(),
      z
        .object({
          kind: z.literal('ssh'),
          host: z.string().min(1).max(500),
          private_key: privateKey.optional(),
          ...shared,
        })
        .strict(),
    ])
    .parse(await c.req.json())
  await demandGitCreation(pool, user, null)
  let row: Omit<GitConnection, 'id'>
  let identity: Record<string, unknown> = {}
  let tested = false
  if (body.kind === 'ssh') {
    const origin = serverOrigin('ssh', body.host)
    await demandHost(user, origin)
    const host = await scanHostKeys(origin)
    const key = await sshKey(body.private_key)
    identity = { public_key: key.public_key, host_keys: host.fingerprints }
    row = {
      provider: 'git',
      origin,
      owner: user.id,
      encrypted_credentials: seal({
        private_key: key.private_key,
        known_hosts: host.known_hosts,
      }),
    }
  } else {
    const origin =
      body.kind === 'github'
        ? 'https://github.com'
        : serverOrigin(body.kind, body.host)
    await demandHost(user, origin)
    row = {
      provider: body.kind === 'http' ? 'git' : body.kind,
      origin,
      owner: user.id,
      encrypted_credentials: seal({
        token: body.token,
        ...(body.kind === 'github' ? {} : { username: body.username }),
      }),
    }
    // A plain Git server can only be asked about a repository.
    const repository =
      body.kind === 'http' && body.repository
        ? repositoryOn(row, body.repository)
        : undefined
    tested = body.kind !== 'http' || !!repository
    if (tested) await tryGit({ ...row, id: '' }, repository)
  }
  const id = randomUUID()
  await permissionTransaction(user, async (db, actor) => {
    await demandGitCreation(db, actor, null)
    await db.query(
      `INSERT INTO git_connections(id,project,name,provider,origin,owner,encrypted_credentials,identity,checked)
       VALUES($1,NULL,$2,$3,$4,$5,$6,$7,CASE WHEN $8::boolean THEN now() END)`,
      [
        id,
        body.name,
        row.provider,
        row.origin,
        row.owner,
        row.encrypted_credentials,
        identity,
        tested,
      ],
    )
    await saveWho(db, actor, { id, owner: actor.id }, body.who)
  })
  return c.json(
    {
      id,
      ...(identity.public_key
        ? {
            public_key: identity.public_key,
            fingerprint: fingerprint(identity.public_key as string),
          }
        : {}),
    },
    201,
  )
})

/** A connection of this person, or any one for whoever manages them. */
async function ownGit(db: Database, actor: User, id: string) {
  const row = (
    await db.query<
      GitConnection & { identity: Record<string, unknown>; name: string }
    >(
      'SELECT * FROM git_connections WHERE id=$1 AND NOT revoked AND (owner=$2 OR $3::boolean)',
      [uuid.parse(id), actor.id, hasServer(actor, 'git.manage')],
    )
  ).rows[0]
  if (!row) throw missing()
  return row
}
/** Someone else's credentials can be removed, but not used or replaced. */
function demandHolder(actor: User, row: GitConnection) {
  if (row.owner && row.owner !== actor.id)
    throw refuse(403, 'Only the person who added this connection can do that.')
}

integrations.put('/integrations/git/:id', async (c) => {
  const body = z
    .object({ name: name.optional(), who: who.optional() })
    .strict()
    .parse(await c.req.json())
  await permissionTransaction(c.get('user'), async (db, actor) => {
    const row = await ownGit(db, actor, c.req.param('id'))
    if (body.who) await saveWho(db, actor, row, body.who)
    if (body.name)
      await db.query('UPDATE git_connections SET name=$2 WHERE id=$1', [
        row.id,
        body.name,
      ])
  })
  return c.json({ saved: true })
})

integrations.get('/integrations/git/:id/secret', async (c) => {
  const user = c.get('user')
  const row = await ownGit(pool, user, c.req.param('id'))
  demandHolder(user, row)
  // A private key signs in as someone. It can be replaced, but not copied.
  if (row.provider === 'github_app' || row.origin.startsWith('ssh://'))
    throw refuse(403, 'Kloud never shows a private key.')
  c.header('Cache-Control', 'no-store')
  return c.json({
    token: (unseal(row.encrypted_credentials) as Credentials).token ?? '',
  })
})
integrations.put('/integrations/git/:id/secret', async (c) => {
  const user = c.get('user')
  const body = z
    .object({ token: secret.optional(), private_key: privateKey.optional() })
    .strict()
    .parse(await c.req.json())
  const row = await ownGit(pool, user, c.req.param('id'))
  demandHolder(user, row)
  const old = unseal(row.encrypted_credentials) as Credentials
  const ssh = row.origin.startsWith('ssh://')
  if (row.provider === 'github_app')
    throw refuse(400, 'Change what this app may read on GitHub.')
  if (ssh ? !body.private_key : !body.token)
    throw refuse(400, ssh ? 'Paste the new private key.' : 'Paste the new one.')
  const key = ssh ? await sshKey(body.private_key) : undefined
  const encrypted = seal(
    key
      ? { ...old, private_key: key.private_key }
      : { ...old, token: body.token },
  )
  // Nothing changes until the new one is known to work.
  const last = await knownRepository(row.id)
  const tested = ssh || row.provider !== 'git' || !!last
  if (tested)
    await tryGit(
      { ...row, id: '', encrypted_credentials: encrypted },
      row.provider === 'git' ? last : undefined,
    )
  await permissionTransaction(user, async (db, actor) => {
    demandHolder(actor, await ownGit(db, actor, row.id))
    await db.query(
      `UPDATE git_connections SET encrypted_credentials=$2,identity=identity||$3::jsonb,problem=NULL,problem_since=NULL,checked=CASE WHEN $4::boolean THEN now() END WHERE id=$1`,
      [row.id, encrypted, key ? { public_key: key.public_key } : {}, tested],
    )
  })
  return c.json({
    tested,
    ...(key
      ? {
          public_key: key.public_key,
          fingerprint: fingerprint(key.public_key),
        }
      : {}),
  })
})

/** A repository that an app really deploys with this connection. */
async function knownRepository(id: string) {
  return (
    await pool.query<{ repository: string }>(
      "SELECT config->>'repository' AS repository FROM deployments WHERE config->>'connection_id'=$1 ORDER BY project,application LIMIT 1",
      [id],
    )
  ).rows[0]?.repository
}

integrations.post('/integrations/git/:id/test', async (c) => {
  const user = c.get('user')
  const body = z
    .object({
      repository: z.string().max(2000).optional(),
      /** The fingerprints that the person compared and accepted. */
      trust: z.array(z.string().max(200)).max(20).optional(),
    })
    .strict()
    .parse(await c.req.json())
  let row = await ownGit(pool, user, c.req.param('id'))
  const ssh = row.origin.startsWith('ssh://')
  if (body.trust) {
    demandHolder(user, row)
    if (!ssh) throw refuse(400, 'Only SSH servers have a host key.')
    const host = await scanHostKeys(row.origin)
    if (
      host.fingerprints.slice().sort().join() !==
      body.trust.slice().sort().join()
    )
      throw refuse(
        409,
        'The server changed its key again. Compare it once more.',
      )
    await permissionTransaction(user, async (db, actor) => {
      const now = await ownGit(db, actor, row.id)
      demandHolder(actor, now)
      await db.query(
        'UPDATE git_connections SET encrypted_credentials=$2,identity=identity||$3::jsonb WHERE id=$1',
        [
          row.id,
          seal({
            ...(unseal(now.encrypted_credentials) as Credentials),
            known_hosts: host.known_hosts,
          }),
          { host_keys: host.fingerprints },
        ],
      )
    })
    row = await ownGit(pool, user, row.id)
  }
  const named = body.repository?.trim()
  try {
    await tryGit(
      row,
      named
        ? repositoryOn(row, named)
        : row.provider === 'git' && !ssh
          ? await knownRepository(row.id)
          : undefined,
      !named,
    )
  } catch (error) {
    if (!(error instanceof ConnectionProblem)) throw error
    return c.json({
      works: false,
      problem: error.kind,
      message: error.message,
      ...(error.kind === 'host_key'
        ? {
            host_keys: (await scanHostKeys(row.origin)).fingerprints,
            old_host_keys: row.identity.host_keys,
          }
        : {}),
    })
  }
  return c.json({ works: true })
})

integrations.delete('/integrations/git/:id', async (c) => {
  await permissionTransaction(c.get('user'), async (db, actor) => {
    const row = await ownGit(db, actor, c.req.param('id'))
    // Nothing can use it any more, so the secret does not stay either.
    await db.query(
      'UPDATE git_connections SET revoked=true,encrypted_credentials=$2 WHERE id=$1',
      [row.id, seal({})],
    )
  })
  return c.json({ removed: true })
})

// ---- Cloudflare

const domainWho = z.discriminatedUnion('type', [
  z.object({ type: z.literal('projects'), projects: slugs.min(1) }).strict(),
  z.object({ type: z.literal('all') }).strict(),
  /** A project that brings its own domains. Nobody else sees the token. */
  z.object({ type: z.literal('own'), project: z.string().min(1) }).strict(),
])
type DomainWho = z.infer<typeof domainWho>
interface ProviderRow {
  id: string
  owner_project: string | null
  encrypted_token: string
  all_projects: boolean
}

async function ownDns(db: Database, actor: User, id: string) {
  const row = (
    await db.query<ProviderRow>('SELECT * FROM dns_providers WHERE id=$1', [
      uuid.parse(id),
    ])
  ).rows[0]
  if (!row) throw missing()
  if (row.owner_project === null) {
    if (!hasServer(actor, 'dns.manage')) throw missing()
  } else await demandProjectAdmin(actor, row.owner_project, db)
  return row
}

/** Every chosen project may use every chosen domain. */
async function saveDomains(
  db: Database,
  row: Pick<ProviderRow, 'id' | 'owner_project'>,
  choice: DomainWho | undefined,
) {
  let projects: string[]
  if (row.owner_project) projects = [row.owner_project]
  else if (!choice) {
    // New domains go to whoever already has the others.
    projects = (
      await db.query(
        'SELECT DISTINCT d.project_slug FROM dns_delegations d JOIN dns_zones z ON z.id=d.zone_id WHERE z.provider_id=$1',
        [row.id],
      )
    ).rows.map((item) => item.project_slug)
    if (!projects.length) return
  } else if (choice.type === 'projects') projects = choice.projects
  else
    projects = (
      await db.query('SELECT slug FROM projects WHERE space IS NULL')
    ).rows.map((item) => item.slug)
  if (choice && !row.owner_project)
    await db.query('UPDATE dns_providers SET all_projects=$2 WHERE id=$1', [
      row.id,
      choice.type === 'all',
    ])
  await db.query(
    'DELETE FROM dns_delegations d USING dns_zones z WHERE z.id=d.zone_id AND z.provider_id=$1 AND NOT d.project_slug=ANY($2::text[])',
    [row.id, projects],
  )
  // Narrower rules that someone set for a project stay as they are.
  await db.query(
    `INSERT INTO dns_delegations(zone_id,project_slug,rules)
     SELECT z.id,p.slug,$3::jsonb FROM dns_zones z CROSS JOIN projects p WHERE z.provider_id=$1 AND p.slug=ANY($2::text[]) ON CONFLICT DO NOTHING`,
    [row.id, projects, wholeZone],
  )
}
const cloudflare = (token: string, id?: string) =>
  new CloudflareDns(token, undefined, id)
async function zonesOf(client: CloudflareDns) {
  return (await client.zones()).map((zone) => ({
    id: zone.id,
    name: dnsName(zone.name),
    account: zone.account?.id ?? null,
  }))
}
const chosenZones = z.array(z.string().min(1).max(100)).min(1).max(1000)
async function saveZones(
  db: Database,
  provider: string,
  found: Awaited<ReturnType<typeof zonesOf>>,
  chosen: string[],
) {
  const zones = found.filter((zone) => chosen.includes(zone.id))
  if (!zones.length) throw refuse(400, 'Choose at least one domain.')
  // A domain that the token no longer shows is only dropped when unchecked.
  await db.query(
    'DELETE FROM dns_zones WHERE provider_id=$1 AND NOT external_id=ANY($2::text[])',
    [provider, chosen],
  )
  for (const zone of zones)
    await db.query(
      'INSERT INTO dns_zones(id,provider_id,external_id,name,account_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT(provider_id,external_id) DO UPDATE SET name=EXCLUDED.name,account_id=EXCLUDED.account_id',
      [randomUUID(), provider, zone.id, zone.name, zone.account],
    )
}

/** What a new token opens. Nothing is saved yet. */
integrations.post('/integrations/cloudflare/domains', async (c) => {
  const body = z
    .object({ token: secret })
    .strict()
    .parse(await c.req.json())
  const user = c.get('user')
  if (
    !hasServer(user, 'dns.manage') &&
    !(await projectsOf(user)).some((item) => item.manage)
  )
    throw refuse(403, 'You need to manage a project to add domains to it.')
  return c.json(await zonesOf(cloudflare(body.token)))
})
integrations.post('/integrations/cloudflare', async (c) => {
  const body = z
    .object({ name, token: secret, zones: chosenZones, who: domainWho })
    .strict()
    .parse(await c.req.json())
  const found = await zonesOf(cloudflare(body.token))
  const id = randomUUID()
  await permissionTransaction(c.get('user'), async (db, actor) => {
    const project = body.who.type === 'own' ? body.who.project : null
    if (project === null) demandServer(actor, 'dns.manage')
    else await demandProjectAdmin(actor, project, db)
    await db.query(
      'INSERT INTO dns_providers(id,name,owner_project,encrypted_token,checked) VALUES($1,$2,$3,$4,now())',
      [id, body.name, project, encryptDnsToken(body.token)],
    )
    await saveZones(db, id, found, body.zones)
    await saveDomains(db, { id, owner_project: project }, body.who)
  })
  return c.json({ id }, 201)
})
integrations.get('/integrations/cloudflare/:id/domains', async (c) => {
  const row = await ownDns(pool, c.get('user'), c.req.param('id'))
  const saved = (
    await pool.query<{ id: string; name: string }>(
      'SELECT external_id AS id,name FROM dns_zones WHERE provider_id=$1 ORDER BY name',
      [row.id],
    )
  ).rows
  const found = await zonesOf(
    cloudflare(decryptDnsToken(row.encrypted_token), row.id),
  )
  return c.json([
    ...found.map((zone) => ({
      id: zone.id,
      name: zone.name,
      used: saved.some((item) => item.id === zone.id),
    })),
    ...saved
      .filter((item) => !found.some((zone) => zone.id === item.id))
      .map((item) => ({ ...item, used: true, gone: true })),
  ])
})
integrations.get('/integrations/cloudflare/:id/secret', async (c) => {
  const row = await ownDns(pool, c.get('user'), c.req.param('id'))
  c.header('Cache-Control', 'no-store')
  return c.json({ token: decryptDnsToken(row.encrypted_token) })
})
integrations.put('/integrations/cloudflare/:id', async (c) => {
  const user = c.get('user')
  const body = z
    .object({
      name: name.optional(),
      token: secret.optional(),
      zones: chosenZones.optional(),
      who: domainWho.optional(),
      enabled: z.literal(true).optional(),
    })
    .strict()
    .parse(await c.req.json())
  const row = await ownDns(pool, user, c.req.param('id'))
  if (body.who && (body.who.type === 'own') !== (row.owner_project !== null))
    throw refuse(400, 'These domains belong to one project.')
  const token = body.token ?? decryptDnsToken(row.encrypted_token)
  const found =
    body.token || body.zones
      ? await zonesOf(cloudflare(token, body.token ? undefined : row.id))
      : []
  await permissionTransaction(user, async (db, actor) => {
    await ownDns(db, actor, row.id)
    await db.query(
      `UPDATE dns_providers SET name=COALESCE($2,name),enabled=enabled OR $3::boolean,encrypted_token=COALESCE($4,encrypted_token),
        checked=CASE WHEN $4::text IS NULL THEN checked ELSE now() END,problem=CASE WHEN $4::text IS NULL THEN problem END,problem_since=CASE WHEN $4::text IS NULL THEN problem_since END WHERE id=$1`,
      [
        row.id,
        body.name ?? null,
        !!body.enabled,
        body.token ? encryptDnsToken(body.token) : null,
      ],
    )
    if (body.zones) await saveZones(db, row.id, found, body.zones)
    if (body.zones || body.who) await saveDomains(db, row, body.who)
  })
  return c.json({ saved: true })
})
integrations.post('/integrations/cloudflare/:id/test', async (c) => {
  const row = await ownDns(pool, c.get('user'), c.req.param('id'))
  try {
    await cloudflare(decryptDnsToken(row.encrypted_token), row.id).check()
  } catch (error) {
    if (!(error instanceof ConnectionProblem)) throw error
    return c.json({ works: false, problem: error.kind, message: error.message })
  }
  return c.json({ works: true })
})
integrations.delete('/integrations/cloudflare/:id', async (c) => {
  await permissionTransaction(c.get('user'), async (db, actor) => {
    const row = await ownDns(db, actor, c.req.param('id'))
    await releaseProviderTunnels(db, row.id)
    await db.query('DELETE FROM dns_providers WHERE id=$1', [row.id])
  })
  return c.json({ removed: true })
})
