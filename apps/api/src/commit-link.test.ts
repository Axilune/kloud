import { test } from 'node:test'
import assert from 'node:assert/strict'
import { commitUrl, sourceCommitUrl } from './commit-link.js'

test('a commit opens on the website of its Git server', () => {
  const before = process.env.GIT_PROVIDER_ORIGINS
  process.env.GIT_PROVIDER_ORIGINS =
    'https://code.example.com:8443, http://plain.example.com'
  const sha = 'a'.repeat(40)
  try {
    for (const [provider_url, repository, expected] of [
      [undefined, 'o/r', `https://github.com/o/r/commit/${sha}`],
      ['https://codeberg.org', 'o/r', `https://codeberg.org/o/r/commit/${sha}`],
      [
        'https://gitlab.com',
        'a/b/c',
        `https://gitlab.com/a/b/c/-/commit/${sha}`,
      ],
      [
        'https://bitbucket.org',
        'o/r',
        `https://bitbucket.org/o/r/commits/${sha}`,
      ],
      ['ssh://git@github.com', 'o/r', `https://github.com/o/r/commit/${sha}`],
      [
        'ssh://git@ssh.github.com:443',
        'o/r',
        `https://github.com/o/r/commit/${sha}`,
      ],
      [
        'ssh://git@code.example.com:2222',
        'o/r',
        `https://code.example.com:8443/o/r/commit/${sha}`,
      ],
      // Nothing says that these have a website.
      ['ssh://git@10.0.0.5', 'o/r', null],
      ['ssh://git@plain.example.com', 'o/r', null],
      ['javascript:alert(1)', 'o/r', null],
      // A login in an address is not passed on.
      [
        'https://me:secret@git.example.com',
        'o/r',
        `https://git.example.com/o/r/commit/${sha}`,
      ],
    ] as const)
      assert.equal(commitUrl({ provider_url, repository }, sha), expected)
    assert.equal(commitUrl({ repository: 'o/r' }, null), null)
    assert.equal(commitUrl({ repository: 'o/r' }, '../x'), null)
    assert.equal(sourceCommitUrl({ type: 'image', image: 'nginx' }, sha), null)
  } finally {
    if (before === undefined) delete process.env.GIT_PROVIDER_ORIGINS
    else process.env.GIT_PROVIDER_ORIGINS = before
  }
})
