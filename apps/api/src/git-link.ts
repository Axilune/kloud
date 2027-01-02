/** Works out how a pasted repository link can be deployed. */
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { requireUser, type Env, type User } from './auth.js'
import { pool } from './db.js'
import { demandService, serviceAccess } from './service-permissions.js'
import { demandGitCreation } from './git-permissions.js'
import { demandServer, hasServer } from './permissions.js'
import { spaceOf } from './space-limits.js'
import { memberSpaces } from './spaces.js'
import { unseal } from './platform-secrets.js'
import { parseRemote, RepositoryRefused } from './git-remote.js'
import {
  accessToken,
  appJwt,
  canonicalRepository,
  getRepository,
  providerOrigin,
  providerRequest,
  type Credentials,
  type GitConnection,
  type Repository,
} from './git-provider.js'
import {
  inspectRepository,
  listBranches,
  usable,
  visibleConnections,
} from './git-connections.js'
import { anonymousConnection, demandPublicHost } from './git-public.js'

export const gitLink = new Hono<Env>()
gitLink.use('/projects/:project/git-link', requireUser)
gitLink.use('/git-link', requireUser)
gitLink.use('/projects/:project/git-repositories', requireUser)
gitLink.use('/git-repositories', requireUser)

/** Accepts what people copy: clone addresses and pages inside a repository. */
export function parseLink(raw: string) {
  let value = raw.trim()
  if (/^[A-Za-z0-9.-]+\.[A-Za-z]{2,}(?::\d+)?\//.test(value))
    value = `https://${value}`
  let rest: string | undefined
  if (/^https:\/\//i.test(value)) {
    value = value.replace(/[?#].*$/, '')
    // GitHub, GitLab and Forgejo each put the branch behind another marker.
    const page = value.match(
      /^(https:\/\/[^/]+\/[^/]+\/[^/]+?(?:\/[^/]+)*?)\/(?:-\/)?(?:(?:tree|blob|src\/branch|raw\/branch)\/(.+)|(?:-|tree|blob|src|issues|pulls?|merge_requests|commits?|releases|actions|settings|wiki|branches|tags)(?:\/.*)?)$/,
    )
    if (page) {
      value = page[1]!
      rest = page[2]?.replace(/\/+$/, '')
    }
  }
  const remote = parseRemote(value)
  if (remote.token)
    throw new HTTPException(400, {
      message:
        'This link contains a token. Add it as a Git connection instead, so the token is stored encrypted.',
    })
  const host = new URL(remote.origin)
  return {
    repository: remote.repository,
    hostname: host.hostname,
    // An SSH port says nothing about the port of the website.
    origin: remote.ssh ? `https://${host.hostname}` : remote.origin,
    ssh: remote.ssh,
    rest: rest && decodeURIComponent(rest),
  }
}
type Link = ReturnType<typeof parseLink>

/** Branch names can contain slashes, so the longest existing one wins. */
export function splitBranch(rest: string | undefined, branches: string[]) {
  const branch = branches
    .filter((name) => rest === name || rest?.startsWith(`${name}/`))
    .sort((a, b) => b.length - a.length)[0]
  return { branch, path: branch ? rest!.slice(branch.length + 1) : '' }
}

/** Whether pushes to a repository can reach Kloud through this connection. */
async function reach(row: GitConnection, link: Link) {
  const credentials = unseal(row.encrypted_credentials) as Credentials
  const token = await accessToken(row, credentials)
  const repository = await getRepository(row, token, link.repository)
  if (row.provider === 'git') return { token, repository, hooks: false }
  if (row.provider !== 'github_app') {
    const data = await providerRequest(row, token, `/repos/${repository.name}`)
    return { token, repository, hooks: !!data.permissions?.admin }
  }
  // Any app can read a public repository, also one it is not installed on.
  const hooks = await providerRequest(
    row,
    appJwt(credentials),
    `/repos/${repository.name}/installation`,
  ).then(
    (data) => data.id === credentials.installation_id,
    () => false,
  )
  return { token, repository, hooks }
}

/** Where the repository will run: an app, or one that is not created yet. */
interface Place {
  project?: string
  service?: string
  inSpace: boolean
}

/**
 * Saved connections that an app could use before it exists. Whether the new
 * app may really use one is checked again when its source is saved.
 */
async function futureConnections(user: User, place: Place) {
  return (
    await pool.query<GitConnection & { name: string }>(
      `SELECT c.* FROM git_connections c WHERE NOT c.revoked
       AND (c.owner=$1 OR (c.owner IS NULL AND ($2::boolean OR (c.all_projects AND NOT $3::boolean)))
         OR ($4::text IS NOT NULL AND EXISTS(SELECT 1 FROM git_connection_projects g WHERE g.connection=c.id AND g.project=$4)))
       AND (c.owner IS NULL OR c.owner=$1 OR EXISTS(SELECT 1 FROM users u WHERE u.id=c.owner AND NOT u.disabled
         AND (u.admin OR EXISTS(SELECT 1 FROM memberships m WHERE m.user_id=u.id AND m.project_slug=$4)))) ORDER BY c.name,c.id`,
      [
        user.id,
        hasServer(user, 'git.manage'),
        place.inSpace,
        place.project ?? null,
      ],
    )
  ).rows
}

/** The saved connections that the app could use, each opened when needed. */
async function candidatesOf(user: User, { project, service, inSpace }: Place) {
  type Access = Pick<
    Awaited<ReturnType<typeof usable>>,
    'broad' | 'bindings'
  > & { row: GitConnection }
  const list: {
    id: string
    name: string
    provider: GitConnection['provider']
    origin: string
    identity?: Record<string, unknown>
    open: () => Promise<Access>
  }[] =
    project && service
      ? (await visibleConnections(pool, user, project, service)).map((row) => ({
          id: row.id,
          name: row.name,
          provider: row.provider,
          origin: row.origin,
          identity: row.identity,
          open: () => usable(pool, user, project, service, row.id),
        }))
      : (await futureConnections(user, { project, inSpace })).map((row) => ({
          id: row.id,
          name: row.name,
          provider: row.provider,
          origin: row.origin,
          identity: row.identity,
          open: async () => {
            providerOrigin(row.provider, row.origin)
            return { row, broad: true, bindings: [] }
          },
        }))
  return list
}

/** The best saved connection of this person that can open the repository. */
async function findConnection(user: User, place: Place, link: Link) {
  const candidates = (await candidatesOf(user, place)).filter(
    (row) => new URL(row.origin).hostname === link.hostname,
  )
  const found = await Promise.all(
    candidates.map(async ({ name, open }) => {
      try {
        const access = await open()
        const reached = await reach(access.row, link)
        if (
          !access.broad &&
          !access.bindings.some(
            (item) => item.repository_id === reached.repository.id,
          )
        )
          return null
        return { ...reached, row: access.row, name }
      } catch (error) {
        // An expired or unrelated connection must not hide one that works.
        if (error instanceof HTTPException) return null
        throw error
      }
    }),
  )
  const rank = (item: NonNullable<(typeof found)[number]>) =>
    (item.hooks ? 4 : 0) +
    (item.row.provider === 'github_app' ? 2 : 0) +
    (item.row.provider === 'git' ? 0 : 1)
  return found
    .filter((item) => item !== null)
    .sort((a, b) => rank(b) - rank(a))[0]
}

async function allowed(action: () => unknown) {
  try {
    await action()
    return true
  } catch (error) {
    if (error instanceof HTTPException) return false
    throw error
  }
}
/** Whether this person may add a connection of their own for the app. */
const mayConnect = async (user: User, { project, service, inSpace }: Place) =>
  project && service
    ? allowed(() => demandGitCreation(pool, user, project, service))
    : inSpace || hasServer(user, 'git.create')

/** What to do when nothing can open the repository. */
async function guidance(user: User, place: Place, link: Link) {
  const connect = await mayConnect(user, place)
  const github = link.hostname === 'github.com'
  const forgejo =
    !github &&
    !['gitlab.com', 'bitbucket.org'].includes(link.hostname) &&
    (await allowed(() => providerOrigin('forgejo', link.origin)))
  const owner = link.repository.split('/')[0]!
  const token = github
    ? {
        provider: 'github',
        url: `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams(
          {
            name: 'Axilune Kloud',
            description: 'Lets Axilune Kloud deploy your repositories',
            target_name: owner,
            contents: 'read',
            repository_hooks: 'write',
          },
        )}`,
        steps: [
          'Open the link. The name and permissions are already filled in.',
          `Under Repository access, choose Only select repositories and pick ${link.repository}.`,
          'Generate the token and paste it here.',
        ],
        note: `If you only collaborate on a repository of ${owner}, GitHub needs a classic token with the repo scope instead.`,
        classic_url:
          'https://github.com/settings/tokens/new?scopes=repo&description=Axilune%20Kloud',
      }
    : {
        // Plain Git works everywhere, but its pushes cannot start a deployment.
        provider: forgejo ? 'forgejo' : 'git',
        url:
          link.hostname === 'gitlab.com'
            ? 'https://gitlab.com/-/user_settings/personal_access_tokens?name=Kloud&scopes=read_repository'
            : link.hostname === 'bitbucket.org'
              ? 'https://bitbucket.org/account/settings/'
              : `${link.origin}/user/settings/applications`,
        steps: [
          'Open the link and create an access token.',
          forgejo
            ? 'Give it read and write access to repositories. Write access lets Kloud add the webhook that starts a deployment on every push.'
            : 'Give it read access to repositories.',
          'Paste the token here, together with your username.',
        ],
      }
  return {
    can_connect: connect,
    provider: token.provider,
    // GitHub is the only one of these with apps that are installed.
    app: github,
    auto_deploy: token.provider !== 'git',
    token,
    ssh_key: true,
    approval:
      !github && !forgejo && hasServer(user, 'git.manage')
        ? `Add ${link.origin} to GIT_PROVIDER_ORIGINS to deploy on every push from this server.`
        : undefined,
  }
}

const describe = (repository: Repository, branches: string[], link: Link) => {
  const { branch, path } = splitBranch(link.rest, branches)
  if (link.rest && !branch)
    throw new HTTPException(422, {
      message: 'The branch in this link does not exist in the repository.',
    })
  return { branch: branch ?? repository.default_branch, path }
}

/** An app that exists, if this person may deploy it. */
async function madePlace(user: User, project: string, service: string) {
  await demandService(user, project, 'deploy', service)
  return { project, service, inSpace: !!(await spaceOf(pool, project)) }
}
/** Where a new app would go, if this person may add one there. */
async function newPlace(
  user: User,
  { project, space }: { project?: string; space?: string },
) {
  if (project) {
    if (!(await serviceAccess(user, project)).allows('create'))
      throw new HTTPException(403, { message: 'Service permission required' })
    return { project, inSpace: !!(await spaceOf(pool, project)) }
  }
  if (!space) demandServer(user, 'projects.create')
  else if (!(await memberSpaces(pool, user)).some((item) => item.id === space))
    throw new HTTPException(404, { message: 'Space not found' })
  return { inSpace: !!space }
}

const linkUrl = z.string().min(1).max(2000)
const placeSchema = z
  .object({
    project: z.string().min(1).optional(),
    space: z.string().uuid().optional(),
  })
  .strict()
gitLink.post('/projects/:project/git-link', async (c) => {
  const body = z
    .object({ service: z.string().min(1), url: linkUrl })
    .strict()
    .parse(await c.req.json())
  const user = c.get('user')
  const place = await madePlace(user, c.req.param('project'), body.service)
  return c.json(await checkLink(user, place, body.url))
})
/** The same check before the app exists, in a project or on its own. */
gitLink.post('/git-link', async (c) => {
  const { url, ...where } = placeSchema
    .extend({ url: linkUrl })
    .parse(await c.req.json())
  const user = c.get('user')
  return c.json(await checkLink(user, await newPlace(user, where), url))
})
gitLink.get('/projects/:project/git-repositories', async (c) => {
  const service = z.string().min(1).parse(c.req.query('service'))
  const user = c.get('user')
  return c.json(
    await appRepositories(
      user,
      await madePlace(user, c.req.param('project'), service),
    ),
  )
})
gitLink.get('/git-repositories', async (c) => {
  const user = c.get('user')
  return c.json(
    await appRepositories(
      user,
      await newPlace(user, placeSchema.parse(c.req.query())),
    ),
  )
})

const perPage = 100
/** More than this from one installation is found by its link instead. */
const maxPages = 10
/** Everything that an installation of a GitHub App was given access to. */
async function installationRepositories(row: GitConnection) {
  const token = await accessToken(
    row,
    unseal(row.encrypted_credentials) as Credentials,
  )
  const read = async (page: number) =>
    z
      .object({ total_count: z.number(), repositories: z.array(z.unknown()) })
      .parse(
        await providerRequest(
          row,
          token,
          `/installation/repositories?per_page=${perPage}&page=${page}`,
        ),
      )
  const first = await read(1)
  const pages = Math.ceil(first.total_count / perPage)
  const rest = await Promise.all(
    Array.from({ length: Math.max(0, Math.min(pages, maxPages) - 1) }, (_, i) =>
      read(i + 2),
    ),
  )
  return {
    repositories: [first, ...rest]
      .flatMap((page) => page.repositories)
      .map((item) => canonicalRepository(item, row.origin)),
    more: pages > maxPages,
  }
}

/** The repositories of every GitHub App that the app could use. */
async function appRepositories(user: User, place: Place) {
  const apps = (await candidatesOf(user, place)).filter(
    (row) => row.provider === 'github_app',
  )
  const read = await Promise.all(
    apps.map(async ({ name, open }) => {
      try {
        const access = await open()
        const { repositories, more } = await installationRepositories(
          access.row,
        )
        return {
          more,
          repositories: repositories.filter(
            (item) =>
              access.broad ||
              access.bindings.some(
                (binding) => binding.repository_id === item.id,
              ),
          ),
        }
      } catch (error) {
        // One app that was uninstalled must not hide the others.
        if (error instanceof HTTPException) return { failed: name }
        throw error
      }
    }),
  )
  const repositories = new Map<string, { name: string; url: string }>()
  for (const item of read.flatMap((app) => app.repositories ?? []))
    repositories.set(item.id, { name: item.name, url: item.url })
  return {
    can_connect: await mayConnect(user, place),
    apps: apps.map(({ id, name, identity }) => ({
      id,
      name,
      // Where GitHub lets its owner choose other repositories.
      manage_url: identity?.slug
        ? `https://github.com/apps/${identity.slug}/installations/new`
        : undefined,
    })),
    repositories: [...repositories.values()].sort((a, b) =>
      a.name.localeCompare(b.name),
    ),
    failed: read.flatMap((app) => app.failed ?? []),
    more: read.some((app) => app.more),
  }
}

async function checkLink(user: User, place: Place, url: string) {
  const link = parseLink(url)
  const found = await findConnection(user, place, link)
  const answer = async (
    row: GitConnection,
    token: string,
    repository: Repository,
  ) => {
    const branches = await listBranches(row, token, repository.name)
    const { branch, path } = describe(
      repository,
      branches.map((item) => item.name),
      link,
    )
    return {
      repository: repository.name,
      repository_id: repository.id,
      provider_url: row.origin,
      url: repository.url,
      default_branch: repository.default_branch,
      branch,
      branches: branches.map((item) => item.name),
      inspection: await inspectRepository(row, token, repository.name, branch, {
        link: path,
      }),
    }
  }
  // A public repository also uses a connection when that brings auto-deploy.
  if (found?.hooks)
    return {
      access: 'connection',
      connection_id: found.row.id,
      connection: found.name,
      auto_deploy: true,
      ...(await answer(found.row, found.token, found.repository)),
    }
  let refused: unknown
  try {
    await demandPublicHost(link.origin, place.inSpace, user)
    const row = anonymousConnection(link.origin)
    const repository = await getRepository(row, '', link.repository)
    return {
      access: 'public',
      auto_deploy: false,
      message:
        'This repository is public, so it can be deployed right away. New pushes do not deploy on their own until you connect an app or token.',
      ...(await answer(row, '', { ...repository, private: false })),
    }
  } catch (error) {
    if (!(error instanceof HTTPException)) throw error
    refused = error
  }
  if (found)
    return {
      access: 'connection',
      connection_id: found.row.id,
      connection: found.name,
      auto_deploy: false,
      ...(await answer(found.row, found.token, found.repository)),
    }
  // Only a refusal can mean that the repository is private.
  if (!(refused instanceof RepositoryRefused)) throw refused
  return {
    access: 'none',
    repository: link.repository,
    provider_url: link.origin,
    message: `Kloud cannot open ${link.repository}. It is private, or the address has a typo: ${link.hostname} gives the same answer for both. If it is private, connect an account that can open it.`,
    help: await guidance(user, place, link),
  }
}
