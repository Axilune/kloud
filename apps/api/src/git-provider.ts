import { createSign } from 'node:crypto'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { ConnectionProblem, noted } from './connection-health.js'
import {
  parseRemote,
  remoteBranches,
  remoteCommit,
  remoteRepository,
} from './git-remote.js'

export const repositoryName = z
  .string()
  .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/)
  .max(201)
export const providerSchema = z.enum([
  'github',
  'github_app',
  'forgejo',
  'gitea',
  // Plain Git over SSH or HTTPS, without a provider API or webhooks.
  'git',
])
export type Provider = z.infer<typeof providerSchema>
export interface Credentials {
  username?: string
  token?: string
  app_id?: string
  private_key?: string
  webhook_secret?: string | null
  known_hosts?: string
  installation_id?: number
}
export interface GitConnection {
  project_access?: boolean
  id: string
  provider: Provider
  origin: string
  encrypted_credentials: string
  owner: string | null
  identity?: Record<string, unknown>
  /** The address that the GitHub App calls, and whether pushes arrive there. */
  hook_id?: string | null
  hook_ready?: boolean
}
export interface Repository {
  id: string
  name: string
  url: string
  default_branch: string
  private: boolean
}

export function providerOrigin(provider: Provider, raw?: string) {
  if (provider === 'github' || provider === 'github_app')
    return 'https://github.com'
  if (provider === 'git') return z.string().parse(raw)
  let url: URL
  try {
    url = new URL(raw ?? '')
  } catch {
    throw new HTTPException(400, {
      message: 'Enter a canonical HTTPS Forgejo/Gitea origin.',
    })
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new HTTPException(400, {
      message:
        'Use an HTTPS provider origin without a path, credentials, query, or fragment.',
    })
  // Administrators explicitly authorize self-hosted origins, including private-network origins.
  const allowed = (process.env.GIT_PROVIDER_ORIGINS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
  if (url.origin !== 'https://codeberg.org' && !allowed.includes(url.origin))
    throw new HTTPException(400, {
      message: `Whoever runs Kloud must first add ${url.origin} to GIT_PROVIDER_ORIGINS in the settings file of the dashboard (.env) and restart it. Kloud only sends tokens to servers that are listed there.`,
    })
  return url.origin
}
export function repositoryFromUrl(
  raw: string,
  origin: string,
  provider?: Provider,
) {
  if (provider === 'git') {
    const remote = parseRemote(raw)
    if (remote.token)
      throw new HTTPException(400, {
        message:
          'Add a new connection for an address that contains a token, so it is stored encrypted.',
      })
    if (remote.origin !== origin)
      throw new HTTPException(400, {
        message: `This connection is for ${origin}. Add another one for a different server.`,
      })
    return remote.repository
  }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new HTTPException(400, {
      message: 'Enter a canonical HTTPS repository URL.',
    })
  }
  if (
    url.origin !== origin ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^\/[^/]+\/[^/]+(?:\.git)?\/?$/.test(url.pathname)
  )
    throw new HTTPException(400, {
      message:
        'Use the selected provider’s HTTPS repository URL without credentials or extra paths.',
    })
  return repositoryName.parse(
    url.pathname
      .replace(/^\//, '')
      .replace(/\/$/, '')
      .replace(/\.git$/, ''),
  )
}
function apiOrigin(connection: Pick<GitConnection, 'provider' | 'origin'>) {
  return connection.provider.startsWith('github')
    ? 'https://api.github.com'
    : `${connection.origin}/api/v1`
}
export async function providerRequest(
  connection: Pick<GitConnection, 'provider' | 'origin'>,
  token: string,
  path: string,
  options: { method?: string; body?: unknown } = {},
) {
  const response = await fetch(`${apiOrigin(connection)}${path}`, {
    method: options.method ?? 'GET',
    redirect: 'error',
    headers: {
      accept: 'application/json',
      ...(token
        ? {
            authorization: `${connection.provider.startsWith('github') ? 'Bearer' : 'token'} ${token}`,
          }
        : {}),
      'content-type': 'application/json',
      'user-agent': 'Kloud',
      ...(connection.provider.startsWith('github')
        ? { 'X-GitHub-Api-Version': '2026-03-10' }
        : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: AbortSignal.timeout(10000),
  }).catch(() => {
    throw new ConnectionProblem(
      'unreachable',
      502,
      'The Git server did not answer. Check its address, and that Kloud can reach it.',
    )
  })
  if (!response.ok) {
    const status = [401, 403, 404, 409, 422].includes(response.status)
      ? response.status
      : 502
    const message =
      response.status === 401
        ? 'The Git server does not accept this token. It may have expired, or part of it is missing.'
        : [403, 404].includes(response.status)
          ? 'The Git server does not open this repository with this connection. Check the name, and which repositories and permissions the token or app has.'
          : `The Git server answered with an error (${response.status}). Try again in a moment.`
    const kind =
      response.status === 401
        ? 'refused'
        : [403, 404].includes(response.status)
          ? 'repository'
          : response.status >= 500
            ? 'unreachable'
            : undefined
    throw kind
      ? new ConnectionProblem(kind, status as 401 | 403 | 404 | 502, message)
      : new HTTPException(status as 409 | 422 | 502, { message })
  }
  if (response.status === 204) return null
  const size = Number(response.headers.get('content-length') ?? 0)
  if (size > 4 * 1024 * 1024)
    throw new HTTPException(502, {
      message: 'Git provider response is too large.',
    })
  const reader = response.body?.getReader()
  if (!reader)
    throw new HTTPException(502, {
      message: 'Git provider returned an empty response.',
    })
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.length
      if (bytes > 4 * 1024 * 1024) {
        await reader.cancel()
        throw new HTTPException(502, {
          message: 'Git provider response is too large.',
        })
      }
      chunks.push(chunk.value)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch (error) {
    if (error instanceof HTTPException) throw error
    throw new HTTPException(502, {
      message: 'Git provider returned an unreadable response.',
    })
  }
}
export function appJwt(credentials: Credentials) {
  const now = Math.floor(Date.now() / 1000)
  const header = Buffer.from(
    JSON.stringify({ alg: 'RS256', typ: 'JWT' }),
  ).toString('base64url')
  const payload = Buffer.from(
    JSON.stringify({ iat: now - 60, exp: now + 540, iss: credentials.app_id }),
  ).toString('base64url')
  const message = `${header}.${payload}`
  try {
    return `${message}.${createSign('RSA-SHA256').update(message).sign(credentials.private_key!, 'base64url')}`
  } catch {
    throw new HTTPException(400, {
      message: 'GitHub App private key is invalid.',
    })
  }
}
export async function accessToken(
  connection: GitConnection,
  credentials: Credentials,
) {
  if (connection.provider === 'git') return ''
  if (connection.provider !== 'github_app') return credentials.token!
  const data = await noted('git', connection.id, () =>
    providerRequest(
      connection,
      appJwt(credentials),
      `/app/installations/${credentials.installation_id}/access_tokens`,
      { method: 'POST' },
    ).catch((error) => {
      // The app was uninstalled, or may no longer sign in.
      if (error instanceof ConnectionProblem && error.kind === 'repository')
        throw new ConnectionProblem(
          'refused',
          error.status as 403,
          error.message,
        )
      throw error
    }),
  )
  return z.string().min(1).parse(data.token)
}
export function canonicalRepository(data: any, origin: string): Repository {
  const name = repositoryName.parse(data.full_name)
  return {
    id: z.union([z.string(), z.number()]).transform(String).parse(data.id),
    name,
    url: `${origin}/${name}`,
    default_branch: z.string().parse(data.default_branch),
    private: Boolean(data.private),
  }
}
export async function getRepository(
  connection: GitConnection,
  token: string,
  name: string,
  /** Set when it worked before, so that no access means it was taken away. */
  known = false,
) {
  return noted(
    'git',
    connection.id,
    async () =>
      connection.provider === 'git'
        ? remoteRepository(connection, name)
        : canonicalRepository(
            await providerRequest(
              connection,
              token,
              `/repos/${repositoryName.parse(name)}`,
            ),
            connection.origin,
          ),
    known ? [] : ['repository'],
  )
}
/** Current commit of a branch, or null when the name is not a branch. */
export async function branchCommit(
  connection: GitConnection,
  token: string,
  name: string,
  branch: string,
) {
  if (connection.provider === 'git')
    return (
      (await remoteBranches(connection, name)).branches.find(
        (item) => item.name === branch,
      )?.commit ?? null
    )
  try {
    const data = await providerRequest(
      connection,
      token,
      `/repos/${repositoryName.parse(name)}/branches/${branch.split('/').map(encodeURIComponent).join('/')}`,
    )
    return z
      .string()
      .regex(/^[a-f0-9]{40}$/)
      .parse(data.commit?.sha ?? data.commit?.id)
  } catch (error) {
    if (error instanceof HTTPException && error.status === 404) return null
    throw error
  }
}
/** File paths at a commit. Very large repositories return only the top level. */
export async function repositoryPaths(
  connection: GitConnection,
  token: string,
  name: string,
  ref: string,
): Promise<string[]> {
  const endpoint = `/repos/${repositoryName.parse(name)}/git/trees/${encodeURIComponent(ref)}`
  const query = connection.provider.startsWith('github')
    ? '?recursive=1'
    : '?recursive=true&per_page=1000'
  const data = await providerRequest(connection, token, endpoint + query).catch(
    (error) => {
      if (error instanceof HTTPException && error.status === 502)
        return providerRequest(connection, token, endpoint)
      throw error
    },
  )
  return z
    .array(z.object({ path: z.string(), type: z.string() }))
    .parse(data.tree)
    .filter((item) => item.type === 'blob')
    .map((item) => item.path)
}
export async function repositoryFile(
  connection: GitConnection,
  token: string,
  name: string,
  path: string,
  ref: string,
) {
  if (path.split('/').some((part) => part === '..') || path.startsWith('/'))
    throw new HTTPException(400)
  const endpoint = `/repos/${repositoryName.parse(name)}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`
  try {
    const file = await providerRequest(connection, token, endpoint)
    if (
      file.type !== 'file' ||
      file.encoding !== 'base64' ||
      file.size > 256000
    )
      return null
    return Buffer.from(file.content, 'base64').toString('utf8')
  } catch (error) {
    if (error instanceof HTTPException && error.status === 404) return null
    throw error
  }
}
/** Adds a file that does not exist yet, using the provider's own API. */
export async function commitFile(
  connection: GitConnection,
  token: string,
  name: string,
  branch: string,
  path: string,
  content: string,
) {
  if (connection.provider === 'git')
    return remoteCommit(connection, name, branch, path, content)
  if ((await repositoryFile(connection, token, name, path, branch)) !== null)
    throw new HTTPException(409, {
      message: `${path} already exists on this branch.`,
    })
  const data = await providerRequest(
    connection,
    token,
    `/repos/${repositoryName.parse(name)}/contents/${path.split('/').map(encodeURIComponent).join('/')}`,
    {
      method: connection.provider.startsWith('github') ? 'PUT' : 'POST',
      body: {
        message: `Add ${path}`,
        content: Buffer.from(content).toString('base64'),
        branch,
      },
    },
  ).catch((error) => {
    if (
      error instanceof HTTPException &&
      [401, 403, 404, 422].includes(error.status)
    )
      throw new HTTPException(409, {
        message:
          'The repository refused the commit. The token needs write access to its contents, and the branch must accept direct pushes.',
      })
    throw error
  })
  return z.string().parse(data.commit?.sha)
}
