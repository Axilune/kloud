/**
 * Passes files from one server to another while they arrive. Only a few parts
 * are held at once, so a large copy needs no room here.
 */
import { createHash } from 'node:crypto'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { pool } from './db.js'

interface Part {
  content: Buffer
  end?: string
}
interface Relay {
  from: string
  to: string
  parts: Map<number, Part>
  next: number
  bytes: number
  changed: Set<() => void>
}
const relays = new Map<string, Relay>()
const held = 2

export function openRelay(id: string, from: string, to: string) {
  relays.set(id, {
    from,
    to,
    parts: new Map(),
    next: 0,
    bytes: 0,
    changed: new Set(),
  })
}
export const relayed = (id: string) => relays.get(id)?.bytes ?? 0
export function closeRelay(id: string) {
  const relay = relays.get(id)
  relays.delete(id)
  relay?.changed.forEach((wake) => wake())
}
const change = (relay: Relay) => relay.changed.forEach((wake) => wake())
/** Shorter than any proxy in between waits for an answer. */
async function until(relay: Relay, ready: () => boolean) {
  const end = Date.now() + 20000
  while (!ready() && Date.now() < end)
    await new Promise<void>((resolve) => {
      const wake = () => {
        clearTimeout(timer)
        relay.changed.delete(wake)
        resolve()
      }
      const timer = setTimeout(wake, end - Date.now())
      relay.changed.add(wake)
    })
  return ready()
}

export const shipWorker = new Hono<{ Variables: { connector: string } }>()
shipWorker.use('/connectors/ship/*', async (c, next) => {
  const value = c.req
    .header('authorization')
    ?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1]
  const row = value
    ? (
        await pool.query(
          'SELECT id FROM connectors WHERE token=$1 AND NOT revoked',
          [createHash('sha256').update(value).digest('hex')],
        )
      ).rows[0]
    : null
  if (!row) throw new HTTPException(401)
  c.set('connector', row.id)
  await next()
})
const path = '/connectors/ship/:transfer/parts/:part'
const open = (id: string, side: 'from' | 'to', connector: string) => {
  const relay = relays.get(id)
  if (relay?.[side] !== connector) throw new HTTPException(410)
  return relay
}
const number = z.coerce.number().int().min(0)
shipWorker.post(path, async (c) => {
  const id = c.req.param('transfer'),
    part = number.parse(c.req.param('part'))
  const relay = open(id, 'from', c.get('connector'))
  const content = Buffer.from(await c.req.arrayBuffer())
  // Sent again because the answer was lost.
  if (part < relay.next) return c.json({ saved: true })
  if (part > relay.next) throw new HTTPException(409)
  const room = await until(
    relay,
    () => relay.parts.size < held || relays.get(id) !== relay,
  )
  open(id, 'from', c.get('connector'))
  if (!room) return c.json({ wait: true }, 202)
  if (part === relay.next) {
    relay.parts.set(part, { content, end: c.req.header('x-kloud-end') })
    relay.next++
    relay.bytes += content.length
    change(relay)
  }
  return c.json({ saved: true })
})
shipWorker.get(path, async (c) => {
  const id = c.req.param('transfer'),
    part = number.parse(c.req.param('part'))
  const relay = open(id, 'to', c.get('connector'))
  // Asking for the next one says that the earlier ones arrived.
  for (const key of relay.parts.keys()) if (key < part) relay.parts.delete(key)
  change(relay)
  await until(relay, () => relay.parts.has(part) || relays.get(id) !== relay)
  open(id, 'to', c.get('connector'))
  const found = relay.parts.get(part)
  if (!found) return c.json({ wait: true }, 202)
  c.header('Content-Type', 'application/octet-stream')
  if (found.end) c.header('x-kloud-end', found.end)
  return c.body(new Uint8Array(found.content))
})
