/**
 * Public repositories that are deployed from a pasted link, without a saved
 * connection. Git reads them anonymously, so no credential can be involved.
 */
import type { PoolClient } from 'pg'
import { HTTPException } from 'hono/http-exception'
import type { DeploymentConfig } from '@kloud/protocol'
import type { User } from './auth.js'
import { hasServer } from './permissions.js'
import { seal } from './platform-secrets.js'
import { spaceOf } from './space-limits.js'
import { hostAddress } from './git-remote.js'
import type { GitConnection } from './git-provider.js'

export const publicGitHosts = [
  'github.com',
  'gitlab.com',
  'codeberg.org',
  'bitbucket.org',
]

/** Such a source names its server, but no connection. */
export const isPublicSource = (
  config: Pick<DeploymentConfig, 'connection_id' | 'provider_url'>,
) => !config.connection_id && !!config.provider_url

export function anonymousConnection(origin: string): GitConnection {
  const url = new URL(origin)
  if (url.protocol !== 'https:' || url.origin !== origin)
    throw new HTTPException(400, {
      message: 'A public repository needs an HTTPS address.',
    })
  return {
    id: '',
    provider: 'git',
    origin,
    owner: null,
    encrypted_credentials: seal({}),
  }
}

/**
 * The API and the servers open this address. Only people who may add Git
 * servers can choose one that is not a well-known public host.
 */
export async function demandPublicOrigin(
  db: Pick<PoolClient, 'query'>,
  project: string,
  origin: string,
  user?: User,
) {
  await demandPublicHost(origin, !!(await spaceOf(db, project)), user)
}
export async function demandPublicHost(
  origin: string,
  inSpace: boolean,
  user?: User,
) {
  const known = publicGitHosts.some((host) => origin === `https://${host}`)
  if (!known && ((user && !hasServer(user, 'git.create')) || inSpace))
    throw new HTTPException(403, {
      message: `Use a repository on ${publicGitHosts.join(', ')}`,
    })
  await hostAddress(origin)
}
