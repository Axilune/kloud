/**
 * Repositories reached with plain Git: an SSH key, or an HTTPS address with an
 * optional username and token. There is no provider API, so Git itself is asked.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HTTPException } from 'hono/http-exception'
import { isPublicIPv4, isPublicIPv6 } from '@kloud/protocol/addresses'
import { unseal } from './platform-secrets.js'
import { ConnectionProblem } from './connection-health.js'
import type { Credentials, GitConnection, Repository } from './git-provider.js'

const fail = (message: string, status: 400 | 409 | 422 = 400) =>
  new HTTPException(status, { message })

/** The server answered, but does not show this repository. */
export class RepositoryRefused extends ConnectionProblem {
  constructor() {
    super(
      'repository',
      422,
      'Git could not read this repository. Check the address, and that the SSH key or token has access to it.',
    )
  }
}

/** Splits an address into a reusable origin, a repository and credentials. */
export function parseRemote(raw: string): {
  ssh: boolean
  origin: string
  repository: string
  username?: string
  token?: string
} {
  const value = raw.trim()
  const short = value.match(/^([A-Za-z0-9_.-]+)@([A-Za-z0-9.-]+):(?!\/)(.+)$/)
  let url: URL
  try {
    url = new URL(short ? `ssh://${short[1]}@${short[2]}/${short[3]}` : value)
  } catch {
    throw fail(
      'Enter a repository address such as git@github.com:owner/repo.git or https://github.com/owner/repo.git',
    )
  }
  const ssh = url.protocol === 'ssh:'
  if ((!ssh && url.protocol !== 'https:') || url.search || url.hash)
    throw fail('Use an SSH or HTTPS repository address.')
  if (ssh && url.password)
    throw fail('SSH repositories use a key, not a password.')
  if (!/^[A-Za-z0-9.-]+$/.test(url.hostname))
    throw fail('Use a hostname or IPv4 address.')
  const repository = url.pathname
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/, '')
  if (
    repository.length > 201 ||
    !/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/.test(repository) ||
    repository.split('/').some((part) => part === '.' || part === '..')
  )
    throw fail('The address must end with the owner and repository name.')
  const username = decodeURIComponent(url.username)
  const password = decodeURIComponent(url.password)
  if (ssh) {
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(username || 'git'))
      throw fail('The SSH username is invalid.')
    const port = url.port && url.port !== '22' ? `:${url.port}` : ''
    return {
      ssh,
      origin: `ssh://${username || 'git'}@${url.hostname}${port}`,
      repository,
    }
  }
  // Git hosts also accept https://TOKEN@host/..., with no username.
  return {
    ssh,
    origin: url.origin,
    repository,
    ...(password
      ? { username: username || 'x-access-token', token: password }
      : username
        ? { username: 'x-access-token', token: username }
        : {}),
  }
}

/** Refuses private addresses unless an administrator listed the origin. */
export async function hostAddress(origin: string) {
  const url = new URL(origin)
  const bare = `${url.protocol}//${url.host}`
  const trusted = (process.env.GIT_PROVIDER_ORIGINS ?? '')
    .split(',')
    .map((item) => item.trim())
    .includes(bare)
  const found = isIP(url.hostname)
    ? [{ address: url.hostname }]
    : await lookup(url.hostname, { all: true }).catch(() => {
        throw fail(`${url.hostname} could not be found.`)
      })
  if (
    !trusted &&
    found.some(
      ({ address }) => !isPublicIPv4(address) && !isPublicIPv6(address),
    )
  )
    throw fail(
      `${url.hostname} is on a private network. An administrator must add ${bare} to GIT_PROVIDER_ORIGINS first.`,
    )
  return found[0]!.address
}

function execute(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string } = {},
) {
  return new Promise<{ code: number; stdout: string; stderr: string }>(
    (resolve) => {
      const child = execFile(
        command,
        args,
        {
          cwd: options.cwd,
          env: options.env ?? { PATH: process.env.PATH },
          timeout: 45000,
          killSignal: 'SIGKILL',
          maxBuffer: 16 * 1024 * 1024,
          windowsHide: true,
        },
        (error, stdout, stderr) =>
          resolve({ code: error ? 1 : 0, stdout, stderr }),
      )
      child.stdin?.on('error', () => {})
      child.stdin?.end(options.input ?? '')
    },
  )
}

/** Keys the server presents now. Later connections must match them. */
export async function scanHostKeys(origin: string) {
  const url = new URL(origin)
  const { stdout } = await execute('ssh-keyscan', [
    '-T',
    '10',
    '-p',
    url.port || '22',
    await hostAddress(origin),
  ])
  const keys = stdout
    .split('\n')
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length === 3)
  if (!keys.length)
    throw fail(`${url.hostname} did not answer on its SSH port.`, 422)
  return {
    // The alias keeps the pinned key valid when the address changes.
    known_hosts: keys.map(([, type, key]) => `kloud ${type} ${key}\n`).join(''),
    fingerprints: keys.map(
      ([, type, key]) =>
        `${type} SHA256:${createHash('sha256')
          .update(Buffer.from(key!, 'base64'))
          .digest('base64')
          .replace(/=+$/, '')}`,
    ),
  }
}

async function temporary<T>(action: (directory: string) => Promise<T>) {
  const directory = await mkdtemp(join(tmpdir(), 'kloud-git-'))
  try {
    return await action(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
const normalizeKey = (key: string) => `${key.replace(/\r\n/g, '\n').trim()}\n`
/** Creates a key when none is given, and returns the half to register. */
export async function sshKey(existing?: string) {
  return temporary(async (directory) => {
    const file = join(directory, 'key')
    if (existing) {
      await writeFile(file, normalizeKey(existing), { mode: 0o600 })
    } else {
      const made = await execute('ssh-keygen', [
        '-q',
        '-t',
        'ed25519',
        '-N',
        '',
        '-C',
        'kloud',
        '-f',
        file,
      ])
      if (made.code) throw fail('An SSH key could not be created.', 422)
    }
    const shown = await execute('ssh-keygen', ['-y', '-P', '', '-f', file])
    if (shown.code)
      throw fail('Paste an unencrypted private key, without a passphrase.')
    return {
      private_key: await readFile(file, 'utf8'),
      public_key: shown.stdout.trim(),
    }
  })
}

/** The fingerprint that Git servers and ssh-keygen show for a public key. */
export const fingerprint = (publicKey: string) =>
  `SHA256:${createHash('sha256')
    .update(Buffer.from(publicKey.split(' ')[1]!, 'base64'))
    .digest('base64')
    .replace(/=+$/, '')}`

/**
 * Signs in over SSH without naming a repository. Git servers then greet the
 * person and hang up, so only a refusal counts as one.
 */
export async function sshSignIn(
  connection: Pick<GitConnection, 'origin' | 'encrypted_credentials'>,
) {
  const credentials = unseal(connection.encrypted_credentials) as Credentials
  const origin = new URL(connection.origin)
  const address = await hostAddress(connection.origin)
  await temporary(async (directory) => {
    const key = join(directory, 'key'),
      hosts = join(directory, 'known_hosts')
    await writeFile(key, credentials.private_key!, { mode: 0o600 })
    await chmod(key, 0o600)
    await writeFile(hosts, credentials.known_hosts!)
    const { stderr, stdout, code } = await execute('ssh', [
      '-F',
      '/dev/null',
      '-T',
      '-i',
      key,
      ...[
        'IdentitiesOnly=yes',
        'BatchMode=yes',
        'ConnectTimeout=10',
        'StrictHostKeyChecking=yes',
        `UserKnownHostsFile=${hosts}`,
        'HostKeyAlias=kloud',
        `HostName=${address}`,
      ].flatMap((option) => ['-o', option]),
      '-p',
      origin.port || '22',
      `${origin.username}@${origin.hostname}`,
    ])
    if (/Host key verification failed/.test(stderr))
      throw new ConnectionProblem(
        'host_key',
        422,
        'The server now presents a different SSH host key.',
      )
    if (/Permission denied/.test(stderr))
      throw new ConnectionProblem(
        'refused',
        422,
        `${origin.hostname} does not accept this key. Add the public key there first.`,
      )
    if (
      code &&
      !stdout.trim() &&
      (!stderr.trim() ||
        /connect to host|timed out|Connection (?:refused|reset|closed)|No route|unreachable|kex_exchange/i.test(
          stderr,
        ))
    )
      throw new ConnectionProblem(
        'unreachable',
        422,
        `${origin.hostname} did not answer. Try again in a moment.`,
      )
  })
}

type Git = (args: string[], input?: string) => Promise<string>
async function withGit<T>(
  connection: Pick<GitConnection, 'origin' | 'encrypted_credentials'>,
  repository: string,
  action: (git: Git, url: string) => Promise<T>,
) {
  const credentials = unseal(connection.encrypted_credentials) as Credentials
  const origin = new URL(connection.origin)
  const address = await hostAddress(connection.origin)
  const url = `${connection.origin}/${repository}.git`
  return temporary(async (directory) => {
    // Pin the address that was just checked, so DNS cannot change in between.
    const settings: [string, string][] = [
      ['core.hooksPath', '/dev/null'],
      ['http.followRedirects', 'false'],
      ['credential.helper', ''],
    ]
    if (origin.protocol === 'https:') {
      const port = origin.port || '443'
      if (!isIP(origin.hostname))
        settings.push([
          'http.curloptResolve',
          `${origin.hostname}:${port}:${address.includes(':') ? `[${address}]` : address}`,
        ])
      if (credentials.token)
        settings.push([
          `http.${url}.extraheader`,
          `AUTHORIZATION: basic ${Buffer.from(
            `${credentials.username ?? 'x-access-token'}:${credentials.token}`,
          ).toString('base64')}`,
        ])
    } else {
      const key = join(directory, 'key'),
        hosts = join(directory, 'known_hosts')
      await writeFile(key, credentials.private_key!, { mode: 0o600 })
      await chmod(key, 0o600)
      await writeFile(hosts, credentials.known_hosts!)
      const quote = (path: string) => `'${path.replaceAll('\\', '/')}'`
      settings.push([
        'core.sshCommand',
        `ssh -F /dev/null -i ${quote(key)} -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=yes -o UserKnownHostsFile=${quote(hosts)} -o HostKeyAlias=kloud -o HostName=${address}`,
      ])
    }
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      SYSTEMROOT: process.env.SYSTEMROOT,
      HOME: directory,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_ALLOW_PROTOCOL: 'https:ssh',
      GIT_CONFIG_COUNT: String(settings.length),
      ...Object.fromEntries(
        settings.flatMap(([key, value], index) => [
          [`GIT_CONFIG_KEY_${index}`, key],
          [`GIT_CONFIG_VALUE_${index}`, value],
        ]),
      ),
    }
    const git: Git = async (args, input) => {
      const result = await execute('git', args, { cwd: directory, env, input })
      if (!result.code) return result.stdout
      // Git output can repeat the address, so only known causes are explained.
      if (/Host key verification failed/.test(result.stderr))
        throw new ConnectionProblem(
          'host_key',
          422,
          'The server now presents a different SSH host key. Open the connection under Integrations to compare it.',
        )
      if (/couldn't find remote ref/i.test(result.stderr))
        throw fail('That branch does not exist in the repository.', 422)
      if (args[0] === 'push')
        throw fail(
          'The repository refused the commit. The key or token needs write access, and the branch must accept direct pushes.',
          409,
        )
      if (
        !result.stderr.trim() ||
        /Could(?:n't| not) (?:connect|resolve)|Failed to connect|timed out|refused|SSL|TLS|error: 5\d\d/i.test(
          result.stderr,
        )
      )
        throw new ConnectionProblem(
          'unreachable',
          422,
          `${origin.hostname} did not answer. Check the address and try again.`,
        )
      throw new RepositoryRefused()
    }
    return action(git, url)
  })
}

export const remoteRepositoryId = (origin: string, name: string) =>
  createHash('sha256').update(`${origin}/${name}`).digest('hex')

export async function remoteBranches(connection: GitConnection, name: string) {
  const output = await withGit(connection, name, (git, url) =>
    git(['ls-remote', '--symref', '--', url, 'HEAD', 'refs/heads/*']),
  )
  const head = output.match(/^ref: refs\/heads\/(\S+)\tHEAD$/m)?.[1]
  const branches = [
    ...output.matchAll(/^([a-f0-9]{40})\trefs\/heads\/(\S+)$/gm),
  ].map(([, commit, branch]) => ({ name: branch!, commit: commit! }))
  if (!branches.length) throw fail('This repository has no branches yet.', 422)
  return { branches, default_branch: head ?? branches[0]!.name }
}
export async function remoteRepository(
  connection: GitConnection,
  name: string,
): Promise<Repository> {
  const { default_branch } = await remoteBranches(connection, name)
  return {
    id: remoteRepositoryId(connection.origin, name),
    name,
    url: `${connection.origin}/${name}`,
    default_branch,
    private: true,
  }
}
async function fetchBranch(git: Git, url: string, branch: string) {
  await git(['init', '--quiet'])
  await git(['remote', 'add', 'origin', url])
  // File contents are left out and only fetched for the few files that matter.
  await git([
    'fetch',
    '--quiet',
    '--depth=1',
    '--no-tags',
    '--filter=blob:none',
    'origin',
    `refs/heads/${branch}`,
  ])
  const commit = (await git(['rev-parse', 'FETCH_HEAD'])).trim()
  const tree = (await git(['ls-tree', '-r', '-z', '--name-only', commit]))
    .split('\0')
    .filter(Boolean)
  return { commit, tree }
}
/** The file list of a branch, with the contents of the requested files. */
export function remoteSnapshot(
  connection: GitConnection,
  name: string,
  branch: string,
  wanted: string[],
) {
  return withGit(connection, name, async (git, url) => {
    const { commit, tree } = await fetchBranch(git, url, branch)
    const files: Record<string, string | null> = {}
    for (const path of wanted) {
      const content = tree.includes(path)
        ? await git(['cat-file', 'blob', `${commit}:${path}`])
        : null
      files[path] = content && content.length <= 256000 ? content : null
    }
    return { commit, tree, files }
  })
}
/** Adds one new file to a branch. Existing files are never replaced. */
export function remoteCommit(
  connection: GitConnection,
  name: string,
  branch: string,
  path: string,
  content: string,
) {
  return withGit(connection, name, async (git, url) => {
    const { commit, tree } = await fetchBranch(git, url, branch)
    if (tree.includes(path))
      throw fail(`${path} already exists on this branch.`, 409)
    const blob = (await git(['hash-object', '-w', '--stdin'], content)).trim()
    await git(['read-tree', commit])
    await git([
      'update-index',
      '--add',
      '--cacheinfo',
      `100644,${blob},${path}`,
    ])
    const root = (await git(['write-tree', '--missing-ok'])).trim()
    const next = (
      await git([
        '-c',
        'user.name=Kloud',
        '-c',
        'user.email=kloud@localhost',
        'commit-tree',
        root,
        '-p',
        commit,
        '-m',
        `Add ${path}`,
      ])
    ).trim()
    await git(['push', '--quiet', 'origin', `${next}:refs/heads/${branch}`])
    return next
  })
}
