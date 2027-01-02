import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import { watchPathSchema } from '@kloud/protocol'
import {
  matchesPath,
  pushChanges,
  pushedPaths,
  skippedLog,
  watchesPush,
} from './watch-paths.js'

test('watch paths cover folders, one level, any level and literal names', () => {
  for (const [pattern, path, expected] of [
    ['apps/api/**', 'apps/api/src/index.ts', true],
    ['apps/api/**', 'apps/api-old/index.ts', false],
    ['apps/api', 'apps/api/src/index.ts', true],
    ['apps/api/', 'apps/api/src/index.ts', true],
    ['apps/api', 'apps/api-old/index.ts', false],
    ['package.json', 'package.json', true],
    ['package.json', 'apps/api/package.json', false],
    ['*.md', 'README.md', true],
    ['*.md', 'docs/a.md', false],
    ['**/*.md', 'README.md', true],
    ['**/*.md', 'docs/deep/a.md', true],
    ['apps/*/src', 'apps/web/src/a.ts', true],
    ['apps/*/src', 'apps/web/lib/src/a.ts', false],
    ['apps/**/test/*.ts', 'apps/a/b/test/x.ts', true],
    ['file?.ts', 'file1.ts', true],
    ['file?.ts', 'file.ts', false],
    ['app/[id]/page.tsx', 'app/[id]/page.tsx', true],
    ['app/[id]/page.tsx', 'app/i/page.tsx', false],
    ['a+b(c)', 'a+b(c)', true],
    ['Apps/api', 'apps/api/a', false],
    ['*b', 'a*b', true],
    ['**', 'anything/at/all', true],
  ] as const)
    assert.equal(matchesPath(pattern, path), expected, `${pattern} ${path}`)
})

test('a pattern made to be slow is answered at once', () => {
  const started = Date.now()
  matchesPath(
    '**/a*a*a*a*a*a*a*a*b/'.repeat(12),
    'aaaaaaaaaaaaaaaaaaaa/'.repeat(200),
  )
  matchesPath('*a'.repeat(128), 'a'.repeat(4000) + 'b')
  assert.ok(Date.now() - started < 1000)
})

test('only safe repository paths are accepted', () => {
  for (const good of ['apps/api/**', '!docs/**', 'apps/api/', ' a b.txt '])
    assert.ok(watchPathSchema.safeParse(good).success, good)
  for (const bad of [
    '',
    '!',
    '/apps',
    '../x',
    'a/../b',
    './a',
    'a\\b',
    '{a,b}/**',
    'a\nb',
  ])
    assert.ok(!watchPathSchema.safeParse(bad).success, bad)
})

const app = { build_file: 'docker/Dockerfile', dockerfile: undefined }
test('left out files win, and the build file always counts', () => {
  const watch = (watch_paths: string[], paths: string[] | null) =>
    watchesPush({ ...app, watch_paths }, paths)
  assert.equal(watch([], ['x']), true)
  assert.equal(watch(['apps/api'], null), true)
  assert.equal(watch(['apps/api'], ['apps/web/a']), false)
  assert.equal(watch(['apps/api', '!**/*.md'], ['apps/api/a.md']), false)
  assert.equal(watch(['!**/*.md'], ['apps/api/a.md']), false)
  assert.equal(watch(['!**/*.md'], ['apps/api/a.md', 'b.ts']), true)
  assert.equal(watch(['apps/api'], ['docker/Dockerfile']), true)
  assert.equal(
    watchesPush(
      { ...app, dockerfile: 'FROM scratch', watch_paths: ['apps/api'] },
      ['docker/Dockerfile'],
    ),
    false,
  )
})

const after = 'b'.repeat(40)
const push = (more: object = {}) => {
  const parsed = z.object({ after: z.string(), ...pushChanges }).parse({
    before: 'a'.repeat(40),
    after,
    created: false,
    forced: false,
    commits: [
      { id: 'c'.repeat(40), added: ['a'], modified: [], removed: ['old'] },
      { id: after, added: [], modified: ['b', 'a'], removed: [] },
    ],
    ...more,
  })
  return pushedPaths(parsed)
}
test('the files of a push are only used when the push surely lists them all', () => {
  assert.deepEqual(push(), ['a', 'old', 'b'])
  const one = { id: after, added: ['a'], modified: [], removed: [] }
  for (const unsure of [
    { before: '0'.repeat(40) },
    { before: undefined },
    { created: true },
    { forced: true },
    { commits: undefined },
    { commits: [] },
    { commits: 'strange' },
    { commits: [{ id: after }] },
    { commits: [{ ...one, id: 'd'.repeat(40) }] },
    { commits: [{ ...one, added: [] }] },
    { commits: Array(1000).fill(one) },
    { commits: [one], total_commits: 9 },
  ])
    assert.equal(push(unsure), null, JSON.stringify(unsure).slice(0, 80))
  assert.deepEqual(push({ commits: [one], total_commits: 1 }), ['a'])
})

test('the history names the files, without control characters or endless lists', () => {
  const log = skippedLog(['a\u001b[31m\nb', ...Array(80).fill('c')])
  assert.ok(!/\u001b/.test(log))
  assert.match(log, /files \(81\)/)
  assert.match(log, /and 31 more/)
})
