import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseLink, splitBranch } from './git-link.js'

test('links copied from a browser or a clone button name the repository', () => {
  for (const [link, repository, rest] of [
    ['https://github.com/o/r', 'o/r', undefined],
    [' github.com/o/r.git ', 'o/r', undefined],
    ['https://github.com/o/r/tree/main/apps/web', 'o/r', 'main/apps/web'],
    [
      'https://github.com/o/r/blob/main/Dockerfile#L3',
      'o/r',
      'main/Dockerfile',
    ],
    ['https://github.com/o/r/pull/12?x=1', 'o/r', undefined],
    ['https://codeberg.org/o/r/src/branch/dev/site/', 'o/r', 'dev/site'],
    ['https://gitlab.com/a/b/c/-/tree/main', 'a/b/c', 'main'],
    ['https://gitlab.com/a/b/c', 'a/b/c', undefined],
  ] as const) {
    const parsed = parseLink(link)
    assert.equal(parsed.repository, repository, link)
    assert.equal(parsed.rest, rest, link)
  }
  assert.equal(parseLink('git@github.com:o/r.git').origin, 'https://github.com')
  assert.throws(() => parseLink('https://secret@github.com/o/r'), /token/)
  assert.throws(() => parseLink('http://github.com/o/r'))
  assert.throws(() => parseLink('file:///etc/passwd'))
})
test('a branch name in a link can contain slashes', () => {
  const branches = ['main', 'feat', 'feat/new']
  assert.deepEqual(splitBranch('feat/new/apps/web', branches), {
    branch: 'feat/new',
    path: 'apps/web',
  })
  assert.deepEqual(splitBranch('gone/x', branches), {
    branch: undefined,
    path: '',
  })
  assert.equal(splitBranch(undefined, branches).branch, undefined)
})
