import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import {
  logMemory,
  logTime,
  type LogEntry,
  type LogReply,
} from '@kloud/protocol/logs'
import { containerLogs, lastLog, logParser } from './container-logs.js'

const container = 'a'.repeat(64)
type Written = [source: 'stdout' | 'stderr', at: string, text: string]
const at = (ms: number) =>
  new Date(Date.UTC(2027, 0, 2) + ms).toISOString().replace('Z', '000000Z')

function frame([source, time, text]: Written) {
  const body = Buffer.from(`${time} ${text}`)
  const head = Buffer.alloc(8)
  head[0] = source === 'stderr' ? 2 : 1
  head.writeUInt32BE(body.length, 4)
  return Buffer.concat([head, body])
}
/** As much of Docker as a log needs: it keeps lines over restarts. */
async function docker(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'kloud-logs-'))
  const socket = join(dir, 'engine.sock')
  const written: Written[] = []
  const readers = new Set<ServerResponse>()
  const asked: URLSearchParams[] = []
  const state = { Running: true, StartedAt: at(0) }
  let labels = {}
  let removed = false
  const server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://docker')
    if (removed) return res.writeHead(404).end('{}')
    if (url.pathname.endsWith('/json'))
      return res.end(
        JSON.stringify({
          Config: { Tty: false, Labels: labels },
          State: state,
        }),
      )
    asked.push(url.searchParams)
    const since = url.searchParams.get('since')
    const [seconds, nanos] = (since ?? '0.0').split('.')
    const from = BigInt(seconds!) * 1000000000n + BigInt(nanos!)
    res.writeHead(200)
    res.flushHeaders()
    for (const line of written
      .slice(-Number(url.searchParams.get('tail')))
      .filter(([, time]) => logTime(time) >= from))
      res.write(frame(line))
    if (!url.searchParams.has('follow') || !state.Running) return res.end()
    readers.add(res)
    res.on('close', () => readers.delete(res))
  })
  await new Promise<void>((resolve) => server.listen(socket, resolve))
  t.after(async () => {
    server.closeAllConnections()
    server.close()
    await rm(dir, { recursive: true })
  })
  return {
    socket,
    asked,
    write(...lines: Written[]) {
      written.push(...lines)
      for (const line of lines)
        for (const reader of readers) reader.write(frame(line))
    },
    stop() {
      state.Running = false
      for (const reader of readers) reader.end()
      readers.clear()
    },
    start(time: string) {
      state.Running = true
      state.StartedAt = time
    },
    /** The connection to Docker breaks. */
    cut() {
      for (const reader of readers) reader.destroy()
    },
    remove() {
      removed = true
      for (const reader of readers) reader.end()
    },
    label(value: object) {
      labels = value
    },
  }
}
function kloud(t: TestContext, socket: string, answers = true) {
  const replies: LogReply[] = []
  const logs = containerLogs(socket, (reply) => {
    replies.push(reply)
    if (answers && reply.type === 'log-entries')
      setImmediate(() => logs.receive({ type: 'log-next', id: reply.id }))
  })
  t.after(() => logs.close())
  const entries = () =>
    replies.flatMap((reply) =>
      reply.type === 'log-entries' ? reply.entries : [],
    )
  return {
    logs,
    replies,
    entries,
    texts: () => entries().map(({ text }) => text),
    open(since?: string) {
      const id = randomUUID()
      logs.receive({ type: 'log-open', id, container, since })
      return id
    },
  }
}
async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 400; i++) {
    if (check()) return
    await delay(10)
  }
  assert.fail(what)
}

test('both outputs arrive in the order in which Docker kept them, once', async (t) => {
  const engine = await docker(t)
  const lines: Written[] = Array.from({ length: 60 }, (_, i) => [
    i % 3 ? 'stdout' : 'stderr',
    at(i),
    `line ${i}\n`,
  ])
  engine.write(...lines.slice(0, 40))
  const { open, texts, entries, replies } = kloud(t, engine.socket)
  open()
  await until(() => texts().length === 40, 'history')
  assert.deepEqual((replies[0] as { entries: LogEntry[] }).entries, [])
  engine.write(...lines.slice(40))
  await until(() => texts().length === 60, 'new lines')
  assert.deepEqual(
    entries().map(({ source, text }) => [source, text]),
    lines.map(([source, , text]) => [source, text.trim()]),
  )
  // Nothing is sent, and Docker is not asked again, while nothing is written.
  const sent = replies.length
  await delay(700)
  assert.equal(replies.length, sent)
  assert.equal(engine.asked.length, 1)
  assert.equal(engine.asked[0]!.get('follow'), '1')
})

test('a restart and a broken connection neither repeat nor lose a line', async (t) => {
  const engine = await docker(t)
  const { open, texts, replies } = kloud(t, engine.socket)
  open()
  await until(() => replies.length === 1, 'open')
  // Two that are equal in everything are still two.
  engine.write(
    ['stdout', at(1), 'same\n'],
    ['stdout', at(1), 'same\n'],
    ['stderr', at(5), 'stopping\n'],
  )
  await until(() => texts().length === 3, 'first run')
  engine.stop()
  // Written while nobody listened, and a little older than the last one.
  engine.write(['stdout', at(4), 'late\n'])
  await delay(50)
  engine.start(at(6))
  engine.write(['stdout', at(7), 'started\n'])
  await until(() => texts().length === 5, 'second run')
  await until(() => engine.asked.length === 2, 'asked again')
  engine.cut()
  engine.write(['stderr', at(8), 'after the cut\n'])
  await until(() => texts().length === 6, 'third connection')
  await delay(300)
  assert.deepEqual(texts(), [
    'same',
    'same',
    'stopping',
    'late',
    'started',
    'after the cut',
  ])
  assert.ok(engine.asked[1]!.get('since'))
  engine.remove()
  await until(() => replies.at(-1)!.type === 'log-end', 'end')
  assert.equal((replies.at(-1) as { reason: string }).reason, 'removed')
})

test('a browser that connects again gets what it missed', async (t) => {
  const engine = await docker(t)
  const memory = logMemory()
  const seen: string[] = []
  const take = (entries: LogEntry[]) =>
    seen.push(...entries.filter(memory.isNew).map(({ text }) => text))
  engine.write(['stdout', at(1), 'one\n'], ['stderr', at(2), 'two\n'])
  const first = kloud(t, engine.socket)
  const id = first.open()
  await until(() => first.texts().length === 2, 'first')
  take(first.entries())
  first.logs.receive({ type: 'log-close', id })
  engine.write(['stdout', at(3), 'three\n'], ['stderr', at(3), 'four\n'])
  await delay(200)
  assert.equal(first.texts().length, 2)
  const second = kloud(t, engine.socket)
  const since = memory.since
  memory.reread()
  second.open(since)
  await until(() => second.texts().length === 4, 'second')
  take(second.entries())
  assert.deepEqual(seen, ['one', 'two', 'three', 'four'])
})

test('a slow reader holds up Docker, and not the memory of the server', async (t) => {
  const engine = await docker(t)
  const { logs, open, replies, texts } = kloud(t, engine.socket, false)
  const id = open()
  await until(() => replies.length === 1, 'open')
  engine.write(
    ...Array.from({ length: 3000 }, (_, i): Written => [
      'stdout',
      at(i),
      `${i} ${'x'.repeat(1000)}\n`,
    ]),
  )
  await delay(300)
  assert.equal(replies.length, 1)
  const next = () => logs.receive({ type: 'log-next', id })
  next()
  await until(() => replies.length === 2, 'second')
  await delay(200)
  assert.equal(replies.length, 2)
  assert.ok(texts().join('').length <= 128 * 1024)
  while (texts().length < 3000) {
    const sent = replies.length
    next()
    await until(() => replies.length > sent, 'next')
  }
  assert.deepEqual(
    texts().map((text) => parseInt(text)),
    Array.from({ length: 3000 }, (_, i) => i),
  )
})

test("containers of Kloud itself stay closed, and too many logs don't open", async (t) => {
  const engine = await docker(t)
  engine.label({ 'kloud.internal': 'true' })
  engine.write(['stdout', at(1), 'private\n'])
  const internal = kloud(t, engine.socket)
  internal.open()
  await until(() => internal.replies.length > 0, 'refused')
  assert.equal(internal.replies[0]!.type, 'log-end')
  assert.deepEqual(engine.asked, [])
  engine.label({})
  const many = kloud(t, engine.socket)
  for (let i = 0; i < 101; i++) many.open()
  assert.equal((many.replies[0] as { reason: string }).reason, 'busy')
  many.logs.receive({ type: 'log-open', id: 'x', container: '../version' })
  assert.equal(many.replies.length, 1)
})

test('a line is whole again, however it was cut', () => {
  const read = (tty: boolean, data: Buffer, size: number) => {
    const found: LogEntry[] = []
    const parser = logParser(tty, (entry) => found.push(entry))
    for (let i = 0; i < data.length; i += size)
      parser.write(data.subarray(i, i + size))
    parser.end()
    return found.map(({ source, text }) => [source, text])
  }
  const frames = Buffer.concat([
    frame(['stdout', at(1), 'a long ']),
    frame(['stderr', at(2), 'between \u00e9\n']),
    frame(['stdout', at(1), 'line\n']),
    frame(['stdout', at(3), '\n']),
  ])
  for (const size of [1, 7, 1000])
    assert.deepEqual(read(false, frames, size), [
      ['stderr', 'between \u00e9'],
      ['stdout', 'a long line'],
      ['stdout', ''],
    ])
  const terminal = Buffer.from(`${at(1)} one\r\n${at(2)} two\r\n${at(3)} $ `)
  for (const size of [1, 7, 1000])
    assert.deepEqual(read(true, terminal, size), [
      ['stdout', 'one'],
      ['stdout', 'two'],
      ['stdout', '$ '],
    ])
  const long = read(true, Buffer.from(`${at(1)} ${'x'.repeat(200000)}\n`), 999)
  assert.ok(long.every(([, text]) => text!.length <= 64 * 1024))
  assert.equal(long.map(([, text]) => text).join('').length, 200000)
})

test('the end of a log that is read once is in order too', async (t) => {
  const engine = await docker(t)
  engine.write(['stderr', at(1), 'one\n'], ['stdout', at(2), 'two\n'])
  assert.equal(
    await lastLog(engine.socket, container, false),
    `${at(1)} one\n${at(2)} two\n`,
  )
  assert.equal(engine.asked[0]!.has('follow'), false)
})
