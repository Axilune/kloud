import { z } from 'zod'

/** A server that sends a log as it grows, instead of its end each time. */
export const logFollowCapability = 'logs-follow-v1'
/** How many lines a log starts with, and how many of them are kept. */
export const logLines = { first: 500, most: 2000 }

/** A time as Docker takes it: seconds and nanoseconds. */
export const logSinceSchema = z.string().regex(/^\d{1,12}\.\d{9}$/)
const time =
  /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?(Z|[+-]\d\d:\d\d)$/
export const logEntrySchema = z.object({
  at: z.string().max(40).regex(time),
  source: z.enum(['stdout', 'stderr']).optional(),
  text: z.string().max(70000),
})
/** From Kloud to a server. Each batch is only sent after the one before it. */
export const logRequestSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('log-open'),
    id: z.uuid(),
    container: z.string().regex(/^[a-f0-9]{64}$/),
    since: logSinceSchema.optional(),
  }),
  z.object({ type: z.literal('log-next'), id: z.uuid() }),
  z.object({ type: z.literal('log-close'), id: z.uuid() }),
])
/** From a server to Kloud. The first batch is empty: the log is open. */
export const logReplySchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('log-entries'),
    id: z.uuid(),
    entries: z.array(logEntrySchema).max(500),
  }),
  z.object({
    type: z.literal('log-end'),
    id: z.uuid(),
    reason: z.enum(['removed', 'busy', 'unavailable']),
  }),
])

/** Nanoseconds, because Docker writes many lines within a millisecond. */
export function logTime(at) {
  const [, seconds, fraction = '', zone] = time.exec(at) ?? []
  if (!seconds) throw new Error('Invalid log time')
  return (
    BigInt(Date.parse(seconds + zone)) * 1000000n +
    BigInt(fraction.padEnd(9, '0'))
  )
}
/** Reads lines that each start with their time. Others are left out. */
export function readTimedLog(output) {
  const entries = []
  for (const line of output.split(/\r?\n/)) {
    const space = line.indexOf(' ')
    const at = space < 0 ? line : line.slice(0, space)
    if (time.test(at))
      entries.push({ at, text: space < 0 ? '' : line.slice(space + 1) })
  }
  return entries
}

// The two outputs of a container are written next to each other, so a line can
// be a moment older than the one before it.
const overlap = 2000000000n
const mostRemembered = 4000

/**
 * Lets a log go on where it stopped. It is read again from a moment before its
 * last line, and what was there already is left out. Lines are counted, so two
 * equal ones that were written at the same time both stay.
 */
export function logMemory() {
  let recent = []
  let newest
  let forgotten = -1n
  let again
  const start = () => {
    const from = newest - overlap
    return from > forgotten ? from : forgotten + 1n
  }
  return {
    /** Where to read from, or undefined if there was nothing yet. */
    get since() {
      if (newest === undefined) return undefined
      const from = start()
      return `${from / 1000000000n}.${String(from % 1000000000n).padStart(9, '0')}`
    },
    /** The next lines are read from `since` again. */
    reread() {
      if (newest === undefined) return
      const from = start()
      recent = recent.filter((line) => line.time >= from)
      again = new Map()
      for (const { key } of recent) again.set(key, (again.get(key) ?? 0) + 1)
    },
    isNew({ at, text }) {
      const time = logTime(at)
      const key = `${at} ${text.length} ${text.length > 400 ? text.slice(0, 200) + text.slice(-200) : text}`
      if (again) {
        if (time < start()) return false
        const times = again.get(key)
        if (times) {
          if (times > 1) again.set(key, times - 1)
          else again.delete(key)
          return false
        }
        if (time > newest) again = undefined
      }
      recent.push({ key, time })
      if (newest === undefined || time > newest) newest = time
      if (recent.length > mostRemembered && !again) {
        recent = recent.filter((line) => line.time >= newest - overlap)
        for (const line of recent.splice(
          0,
          Math.max(0, recent.length - mostRemembered / 2),
        ))
          if (line.time > forgotten) forgotten = line.time
      }
      return true
    },
  }
}
