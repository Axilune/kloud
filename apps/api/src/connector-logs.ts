import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { streamSSE } from 'hono/streaming'
import type { WebSocket } from 'ws'
import {
  logFollowCapability,
  logMemory,
  logReplySchema,
  logSinceSchema,
  logTime,
  readTimedLog,
  type LogEntry,
  type LogReply,
  type LogRequest,
} from '@kloud/protocol/logs'
import { connectorRpc, connectorSocket } from './connector-rpc.js'

/** Nothing comes after null. */
type Batch = LogEntry[] | null
interface OpenLog {
  /** The next lines. Until it is called again, the server sends no others. */
  next(): Promise<Batch>
  close(): void
}
const mostOpen = 500
const open = new Map<
  string,
  { socket: WebSocket; receive: (batch: Batch) => void }
>()
/** Sockets whose end also ends their logs. */
const watched = new WeakSet<WebSocket>()

export function acceptLog(socket: WebSocket, raw: unknown) {
  const id = (raw as LogReply).id
  const log = open.get(id)
  // One that was closed here may still have been on its way.
  if (!log || log.socket !== socket) return
  const reply = logReplySchema.safeParse(raw).data
  log.receive(reply?.type === 'log-entries' ? reply.entries : null)
}
function followLog(
  connector: string,
  container: string,
  since?: string,
): OpenLog {
  const socket = connectorSocket(connector)
  if (open.size >= mostOpen)
    throw new HTTPException(429, { message: 'Too many open logs' })
  const id = randomUUID()
  const send = (message: LogRequest) => {
    if (socket.readyState === 1) socket.send(JSON.stringify(message))
  }
  // Undefined until something arrives. A server sends one batch at a time.
  let arrived: Batch | undefined
  let wake = () => {}
  let asked = false
  const receive = (batch: Batch) => {
    if (arrived === null) return
    arrived = arrived === undefined ? batch : null
    if (arrived === null) {
      open.delete(id)
      send({ type: 'log-close', id })
    }
    wake()
  }
  open.set(id, { socket, receive })
  if (!watched.has(socket)) {
    watched.add(socket)
    socket.once('close', () => {
      for (const log of [...open.values()])
        if (log.socket === socket) log.receive(null)
    })
  }
  send({ type: 'log-open', id, container, since })
  return {
    async next() {
      if (asked && arrived !== null) send({ type: 'log-next', id })
      asked = true
      if (arrived === undefined)
        await new Promise<void>((resolve) => (wake = resolve))
      const batch = arrived ?? null
      if (batch) arrived = undefined
      return batch
    },
    close() {
      if (arrived !== null) {
        arrived = undefined
        receive(null)
      }
    },
  }
}
/** A server that cannot follow a log yet is asked for its end each time. */
function repeatedLog(
  connector: string,
  container: string,
  owner: string,
): OpenLog {
  const memory = logMemory()
  let closed = false
  let first = true
  return {
    async next() {
      for (; !closed; first = false) {
        if (!first) await delay(1500)
        if (closed) break
        const result = await connectorRpc(connector, {
          kind: 'runtime',
          action: 'logs',
          container,
          owner,
        }).catch(() => null)
        if (!result) return null
        memory.reread()
        // It sends the two outputs of a container in any order.
        const entries = readTimedLog(String(result.output ?? ''))
          .map((entry) => ({ entry, time: logTime(entry.at) }))
          .sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0))
          .map(({ entry }) => entry)
          .filter(memory.isNew)
        if (entries.length || first) {
          first = false
          return entries
        }
      }
      return null
    },
    close() {
      closed = true
    },
  }
}

export interface LogTarget {
  connector: string
  container: string
  /** Of the connector. */
  capabilities: string[]
  /** Who reads it. */
  owner: string
  /** Removes what nobody may see. */
  clean?: (text: string) => string
}
/**
 * Sends a log to the browser. `find` says which container it is and throws when
 * the person may not read it. It is asked again before every batch, and while
 * nothing is written.
 */
export async function sendLog(c: Context, find: () => Promise<LogTarget>) {
  const since = logSinceSchema.optional().safeParse(c.req.query('since'))
  if (!since.success)
    throw new HTTPException(400, { message: 'Invalid start of the log' })
  await find()
  c.header('X-Accel-Buffering', 'no')
  return streamSSE(c, async (stream) => {
    let log: OpenLog | undefined
    let from = since.data
    let sent = Date.now()
    stream.onAbort(() => log?.close())
    try {
      while (!stream.aborted) {
        const target = await find()
        if (stream.aborted) break
        const current = (log = target.capabilities.includes(logFollowCapability)
          ? followLog(target.connector, target.container, from)
          : repeatedLog(target.connector, target.container, target.owner))
        let next = current.next()
        while (true) {
          let timer: NodeJS.Timeout | undefined
          const batch = await Promise.race([
            next,
            new Promise<undefined>((resolve) => {
              timer = setTimeout(resolve, 1500, undefined)
            }),
          ])
          clearTimeout(timer)
          if (stream.aborted) return
          const now = await find()
          const replaced =
            now.container !== target.container ||
            now.connector !== target.connector
          if (batch) {
            const { clean } = now
            await stream.writeSSE({
              data: JSON.stringify({
                entries: clean
                  ? batch.map((entry) => ({
                      ...entry,
                      text: clean(entry.text),
                    }))
                  : batch,
              }),
            })
            sent = Date.now()
            if (!replaced) next = current.next()
          } else if (batch === null && !replaced)
            throw new Error('The log stopped')
          else if (Date.now() - sent > 15000) {
            // So that proxies and the browser know that it is still there.
            await stream.writeSSE({ event: 'alive', data: '' })
            sent = Date.now()
          }
          if (replaced) {
            current.close()
            from = undefined
            break
          }
        }
      }
    } catch {
      if (!stream.aborted)
        await stream.writeSSE({
          event: 'unavailable',
          data: 'Log access ended or host unavailable',
        })
    } finally {
      log?.close()
    }
  })
}
