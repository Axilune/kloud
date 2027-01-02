import { strict as assert } from 'node:assert'
import test from 'node:test'
import { readLog } from '../src/log-lines.ts'

const level = (text: string) => readLog(text)[0]?.level

test('a line has its time apart, and a trace belongs to its error', () => {
  const at = '2026-12-01T10:00:00.123456789Z'
  const lines = readLog(
    `${at} \u001b[32mReady\u001b[0m\n${at} TypeError: no\n${at}     at run (a.js:1)\n${at} GET / 200\n`,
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
  assert.deepEqual(readLog(''), [])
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
