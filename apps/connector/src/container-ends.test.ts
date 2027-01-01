import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lastLines, unframe } from './container-ends.js'
import { clickhouseConfig } from './database-engines.js'
import { clickhouseDefaults } from '@kloud/protocol/databases'

const frame = (text: string) => {
  const body = Buffer.from(text),
    head = Buffer.alloc(8)
  head[0] = 1
  head.writeUInt32BE(body.length, 4)
  return Buffer.concat([head, body])
}
test('log pieces are put together, however they arrive', () => {
  const all = Buffer.concat([frame('one é\n'), frame(''), frame('two\n')])
  for (const size of [1, 3, 9, all.length]) {
    const lines = lastLines()
    const add = unframe((chunk) => lines.add(chunk))
    for (let at = 0; at < all.length; at += size)
      add(all.subarray(at, at + size))
    assert.equal(lines.read(), 'one é\ntwo\n')
  }
})
test('only the last whole lines are kept', () => {
  const lines = lastLines(20)
  for (let i = 0; i < 1000; i++) lines.add(Buffer.from(`line ${i}\n`))
  assert.equal(lines.read(), 'line 998\nline 999\n')
})
test('ClickHouse gets only the settings that someone chose', () => {
  const none = clickhouseConfig(clickhouseDefaults)
  assert.equal(none['kloud.yaml'], 'logger:\n  size: 100M\n  count: 3\n')
  const some = clickhouseConfig({
    ...clickhouseDefaults,
    queries: 'off',
    server: 7,
    memory_mb: 2048,
    custom: '<clickhouse><a>1</a></clickhouse>',
  })
  assert.match(some['kloud.yaml'], /^query_log:\n {2}'@remove': '1'$/m)
  assert.match(
    some['kloud.yaml'],
    /^trace_log:\n {2}ttl: event_date \+ INTERVAL 7 DAY DELETE$/m,
  )
  assert.match(some['kloud.yaml'], /^max_server_memory_usage: 2147483648$/m)
  assert.match(some['kloud-custom.xml'], /<a>1<\/a>/)
  assert.equal(some['kloud-custom.yaml'], '{}\n')
})
