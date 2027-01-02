import { strict as assert } from 'node:assert'
import test from 'node:test'
import { logFeed, readLog } from '../src/log-lines.ts'

const at = '2026-12-01T10:00:00.123456789Z'
const level = (text: string) => readLog([{ at, text }])[0]?.level

test('a line has its time apart, and a trace belongs to its error', () => {
  const lines = readLog(
    [
      '\u001b[32mReady\u001b[0m',
      'TypeError: no',
      '    at run (a.js:1)',
      'GET / 200',
    ].map((text) => ({ at, text })),
  )
  assert.deepEqual(
    lines.map(({ text, level, continued }) => [text, level, continued]),
    [
      ['Ready', undefined, undefined],
      ['TypeError: no', 'error', undefined],
      ['    at run (a.js:1)', 'error', true],
      ['GET / 200', undefined, undefined],
    ],
  )
  assert.equal(lines[0]!.at, at)
  assert.deepEqual(readLog([]), [])
})

test('only what says so is an error or a warning', () => {
  for (const text of [
    '2026 [error] 12#0: upstream timed out',
    '{"level":50,"msg":"x"}',
    'level=error msg=x',
    'ERROR:  relation does not exist',
    'Error: connect ECONNREFUSED',
  ])
    assert.equal(level(text), 'error', text)
  for (const text of ['WARNING: x', '{"level":"warn"}', '(node:1) Warning: x'])
    assert.equal(level(text), 'warn', text)
  for (const text of ['GET /error 200', 'Done with 0 errors', 'LOG:  ready'])
    assert.equal(level(text), undefined, text)
})

const entry = (second: number, text: string, source = 'stdout') => ({
  at: `2027-01-02T00:00:${String(second).padStart(2, '0')}.000000001Z`,
  source: source as 'stdout' | 'stderr',
  text,
})
const texts = (feed: ReturnType<typeof logFeed>) =>
  feed.lines.map(({ text }) => text)

test('new lines come after those that are there, which stay the same', () => {
  const feed = logFeed()
  feed.add([entry(1, 'one'), entry(2, 'Error: two', 'stderr')])
  const before = feed.lines
  feed.add([])
  assert.equal(feed.lines, before)
  feed.add([entry(3, '  three'), entry(4, 'four', 'stderr')])
  assert.deepEqual(texts(feed), ['one', 'Error: two', '  three', 'four'])
  assert.equal(feed.lines[0], before[0])
  assert.equal(feed.lines[1], before[1])
  // The other output does not belong to the error above it.
  assert.equal(feed.lines[2]!.continued, undefined)
})

test('after a lost connection nothing is there twice, and nothing is missing', () => {
  const feed = logFeed()
  assert.equal(feed.resume(), undefined)
  const first = [
    entry(1, 'old'),
    entry(10, 'same'),
    entry(10, 'same'),
    entry(10, 'last', 'stderr'),
  ]
  feed.add(first)
  const before = feed.lines
  const since = feed.resume()
  assert.equal(since, `${Date.UTC(2027, 0, 2) / 1000 + 8}.000000001`)
  // Nothing new.
  feed.add(first.slice(1))
  assert.equal(feed.lines, before)
  feed.resume()
  feed.add([...first, entry(9, 'late'), entry(10, 'same'), entry(11, 'new')])
  assert.deepEqual(texts(feed), [
    'old',
    'same',
    'same',
    'last',
    'late',
    'same',
    'new',
  ])
})

test('a log keeps its last lines only, and can still go on', () => {
  const feed = logFeed()
  const many = Array.from({ length: 9000 }, (_, i) => entry(5, `${i}`))
  for (let i = 0; i < many.length; i += 500) feed.add(many.slice(i, i + 500))
  assert.equal(feed.lines.length, 2000)
  assert.equal(feed.lines.at(-1)!.text, '8999')
  assert.equal(new Set(feed.lines.map(({ id }) => id)).size, 2000)
  feed.add(
    Array.from({ length: 50 }, (_, i) =>
      entry(20 + (i % 2), 'x'.repeat(65536)),
    ),
  )
  assert.ok(feed.lines.reduce((sum, { raw }) => sum + raw.length, 0) <= 2 ** 21)
})
