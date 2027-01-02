/** Sends the log of a container to Kloud while it is written. */
import { request, type IncomingMessage } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import {
  logLines,
  logMemory,
  logRequestSchema,
  type LogEnd,
  type LogEntry,
  type LogReply,
} from '@kloud/protocol/logs'
import { unframe } from './container-ends.js'
import { engine } from './deployment-process.js'

type Source = 'stdout' | 'stderr'
/** Each open log is a connection to Docker. */
const mostOpen = 100
const mostText = 64 * 1024
const batch = { entries: 500, text: 128 * 1024 }
const timed =
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/

/**
 * Turns what Docker sends into lines, in the order in which it kept them.
 * Docker cuts a long line into pieces, and puts a time before each of them.
 */
export function logParser(tty: boolean, emit: (entry: LogEntry) => void) {
  const open = new Map<Source, { at: string; parts: Buffer[]; size: number }>()
  const last = new Map<Source, string>()
  function finish(source: Source) {
    const line = open.get(source)
    if (!line) return
    open.delete(source)
    const text = Buffer.concat(line.parts)
      .toString('utf8')
      .replace(/\r?\n$/, '')
    for (const part of text.split(/\r?\n/))
      for (let from = 0; !from || from < part.length; from += mostText)
        emit({ at: line.at, source, text: part.slice(from, from + mostText) })
  }
  function piece(source: Source, data: Buffer) {
    const space = data.subarray(0, 41).indexOf(0x20)
    const stamp = space < 0 ? '' : data.toString('latin1', 0, space)
    const body = timed.test(stamp) ? data.subarray(space + 1) : data
    let line = open.get(source)
    if (!line) {
      const at = body === data ? last.get(source) : stamp
      if (!at) return
      last.set(source, at)
      line = { at, parts: [], size: 0 }
      open.set(source, line)
    }
    line.parts.push(body)
    line.size += body.length
    if (body.at(-1) === 0x0a || line.size >= mostText) finish(source)
  }
  let waiting: Buffer[] = []
  let size = 0
  const add = (chunk: Buffer) => {
    waiting.push(chunk)
    size += chunk.length
  }
  const take = (source: Source) => {
    const data = Buffer.concat(waiting)
    waiting = []
    size = 0
    if (data.length) piece(source, data)
  }
  return {
    write: tty
      ? (chunk: Buffer) => {
          // A terminal has one output, without anything between its lines.
          for (let from = 0; from < chunk.length;) {
            const end = chunk.indexOf(0x0a, from) + 1
            add(chunk.subarray(from, end || undefined))
            if (end || size >= mostText) take('stdout')
            from = end || chunk.length
          }
        }
      : unframe((chunk, source, whole) => {
          add(chunk)
          if (whole) take(source)
        }),
    end() {
      if (tty) take('stdout')
      finish('stdout')
      finish('stderr')
    },
  }
}

async function readLog(
  socketPath: string,
  container: string,
  tty: boolean,
  query: string,
  signal: AbortSignal,
  onEntries: (entries: LogEntry[]) => Promise<void> | void,
) {
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = request(
      {
        socketPath,
        path: `/containers/${container}/logs?stdout=1&stderr=1&timestamps=1&${query}`,
        signal,
      },
      resolve,
    )
    req.on('error', reject)
    req.end()
  })
  if (response.statusCode !== 200) {
    response.resume()
    throw new Error(`Docker returned ${response.statusCode}`)
  }
  let entries: LogEntry[] = []
  const parser = logParser(tty, (entry) => entries.push(entry))
  const pass = async () => {
    const found = entries
    entries = []
    await onEntries(found)
  }
  await pass()
  // Docker waits while these are on their way, so nothing piles up here.
  for await (const chunk of response) {
    parser.write(chunk)
    if (entries.length) await pass()
  }
  parser.end()
  if (entries.length) await pass()
}

/** The end of a log, read once. */
export async function lastLog(
  socketPath: string,
  container: string,
  tty: boolean,
) {
  const lines: string[] = []
  await readLog(
    socketPath,
    container,
    tty,
    'tail=200',
    AbortSignal.timeout(10000),
    (entries) => {
      for (const { at, text } of entries) lines.push(`${at} ${text}\n`)
    },
  )
  let size = 0
  let first = lines.length
  while (first && size + lines[first - 1]!.length <= 48000)
    size += lines[--first]!.length
  return lines.slice(first).join('')
}

/** Goes on after a restart of the container or of Docker, until it is removed. */
async function follow(
  socketPath: string,
  container: string,
  since: string | undefined,
  signal: AbortSignal,
  onEntries: (entries: LogEntry[]) => Promise<void>,
): Promise<LogEnd> {
  const memory = logMemory()
  const pause = (time: number) =>
    delay(time, undefined, { signal }).catch(() => undefined)
  let opened = false
  let failures = 0
  let quiet = 0
  /** When the run began whose log was read to its end. */
  let read: string | undefined
  while (!signal.aborted) {
    try {
      const item = await engine(
        socketPath,
        'GET',
        `/containers/${container}/json`,
      )
      if (item.Config.Labels?.['kloud.internal'] === 'true')
        return 'unavailable'
      const { StartedAt, Running } = item.State
      if (!Running && read === StartedAt) {
        failures = 0
        await pause(1000)
        continue
      }
      const from = memory.since ?? since
      memory.reread()
      await readLog(
        socketPath,
        container,
        !!item.Config.Tty,
        `follow=1&tail=${from ? logLines.most : logLines.first}${from ? `&since=${from}` : ''}`,
        signal,
        async (entries) => {
          failures = 0
          const found = entries.filter(memory.isNew)
          if (found.length) quiet = 0
          // The first time also says that the log is open.
          if (found.length || !opened) await onEntries(found)
          opened = true
        },
      )
      read = StartedAt
      await pause(Math.min(250 * 2 ** quiet++, 5000))
    } catch (error) {
      if (signal.aborted) break
      if (error instanceof Error && error.message.includes('failed (404)'))
        return 'removed'
      if (++failures > 5) return 'unavailable'
      await pause(1000)
    }
  }
  return 'unavailable'
}

/** The logs that Kloud follows over one connection. */
export function containerLogs(
  socketPath: string,
  send: (reply: LogReply) => void,
) {
  const open = new Map<string, { stop: AbortController; next: () => void }>()
  function start(id: string, container: string, since?: string) {
    if (open.has(id)) return
    if (open.size >= mostOpen) {
      send({ type: 'log-end', id, reason: 'busy' })
      return
    }
    const stop = new AbortController()
    const entry = { stop, next: () => {} }
    open.set(id, entry)
    const deliver = (entries: LogEntry[]) =>
      new Promise<void>((resolve) => {
        if (stop.signal.aborted) return resolve()
        entry.next = resolve
        send({ type: 'log-entries', id, entries })
      })
    let waiting: LogEntry[] = []
    let size = 0
    let sending: Promise<void> | undefined
    // Lines that are written together also arrive together.
    async function flush() {
      await delay(100)
      while (waiting.length && !stop.signal.aborted) {
        let count = 0
        let text = 0
        while (
          count < Math.min(waiting.length, batch.entries) &&
          (!count || text + waiting[count]!.text.length <= batch.text)
        )
          text += waiting[count++]!.text.length
        size -= text
        await deliver(waiting.splice(0, count))
      }
      sending = undefined
    }
    void follow(socketPath, container, since, stop.signal, async (entries) => {
      if (!entries.length) return deliver([])
      for (const entry of entries) {
        waiting.push(entry)
        size += entry.text.length
      }
      sending ??= flush()
      if (waiting.length > batch.entries * 2 || size > batch.text * 2)
        await sending
    }).then(async (reason) => {
      await sending
      if (open.get(id) !== entry) return
      open.delete(id)
      send({ type: 'log-end', id, reason })
    })
  }
  function end(id: string) {
    const entry = open.get(id)
    open.delete(id)
    entry?.stop.abort()
    entry?.next()
  }
  return {
    receive(raw: unknown) {
      const message = logRequestSchema.safeParse(raw).data
      if (message?.type === 'log-open')
        start(message.id, message.container, message.since)
      else if (message?.type === 'log-next') open.get(message.id)?.next()
      else if (message) end(message.id)
    },
    close() {
      for (const id of [...open.keys()]) end(id)
    },
  }
}
