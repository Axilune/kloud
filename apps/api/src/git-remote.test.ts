import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseRemote, scanHostKeys } from './git-remote.js'
import { providerOrigin, repositoryFromUrl } from './git-provider.js'

test('repository addresses separate the server, repository and credentials', () => {
  const github = {
    ssh: true,
    origin: 'ssh://git@github.com',
    repository: 'owner/repo',
  }
  assert.deepEqual(parseRemote('git@github.com:owner/repo.git'), github)
  assert.deepEqual(parseRemote('ssh://git@github.com:22/owner/repo'), github)
  assert.equal(
    parseRemote('ssh://forgejo@git.example.com:2222/a/b.git').origin,
    'ssh://forgejo@git.example.com:2222',
  )
  assert.deepEqual(
    parseRemote('https://user:p%40t@github.com/owner/repo.git'),
    {
      ssh: false,
      origin: 'https://github.com',
      repository: 'owner/repo',
      username: 'user',
      token: 'p@t',
    },
  )
  assert.equal(parseRemote('https://tok@github.com/o/r').token, 'tok')
  assert.equal(parseRemote('https://github.com/o/r').token, undefined)
  assert.equal(
    parseRemote('https://gitlab.com/group/sub/repo.git').repository,
    'group/sub/repo',
  )
  for (const bad of [
    '',
    'owner/repo',
    'http://github.com/o/r',
    'file:///etc/passwd',
    'ext::sh -c id',
    '-oProxyCommand=id@host:o/r',
    'ssh://-oProxyCommand=id@host/o/r',
    'https://github.com/o',
    'https://github.com/../r/x/..%2f',
    'https://github.com/o/r?token=x',
    'https://[::1]/o/r',
    "git@host:o/r'$(id)",
  ])
    assert.throws(() => parseRemote(bad), bad)
})
test('a saved connection only accepts its own server, and never a token', () => {
  const origin = providerOrigin('git', 'https://github.com')
  assert.equal(
    repositoryFromUrl('https://github.com/o/other.git', origin, 'git'),
    'o/other',
  )
  assert.throws(() => repositoryFromUrl('https://evil.test/o/r', origin, 'git'))
  assert.throws(() =>
    repositoryFromUrl('https://a:b@github.com/o/r', origin, 'git'),
  )
})
test('private addresses need approval from an administrator', async () => {
  const previous = process.env.GIT_PROVIDER_ORIGINS
  delete process.env.GIT_PROVIDER_ORIGINS
  try {
    for (const host of ['127.0.0.1', '10.0.0.5', '169.254.169.254'])
      await assert.rejects(scanHostKeys(`ssh://git@${host}`), /private network/)
  } finally {
    if (previous !== undefined) process.env.GIT_PROVIDER_ORIGINS = previous
  }
})
