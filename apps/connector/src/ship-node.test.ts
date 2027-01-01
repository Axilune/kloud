import assert from 'node:assert/strict'
import test from 'node:test'
import { difference, mismatch, type Entry } from './ship-node.js'

const entry = (path: string, facts: string, mark = '1'): Entry => [
  path,
  facts,
  mark,
]
test('the second copy has only what changed since the first', () => {
  const before = [
    entry('.', 'd'),
    entry('same', 'f 1'),
    entry('grew', 'f 1'),
    entry('gone', 'f 1'),
    entry('kind', 'f 1'),
  ]
  const now = [
    entry('.', 'd', '2'),
    entry('same', 'f 1'),
    entry('grew', 'f 1', '2'),
    entry('kind', 'd', '2'),
    entry('new', 'f 1'),
  ]
  const { changed, deleted } = difference(before, now)
  assert.deepEqual(
    changed.map(([path]) => path),
    ['.', 'grew', 'kind', 'new'],
  )
  assert.deepEqual(deleted, ['gone', 'kind'])
})
test('a copy that is not complete is noticed', () => {
  const files = [entry('.', 'd'), entry('a', 'f 1')]
  assert.equal(
    mismatch(files, [entry('.', 'd', '9'), entry('a', 'f 1')]),
    undefined,
  )
  assert.equal(mismatch(files, [entry('.', 'd')]), 'a')
  assert.equal(mismatch(files, [entry('.', 'd'), entry('a', 'f 2')]), 'a')
  assert.ok(mismatch(files, [...files, entry('b', 'f 1')]))
})
