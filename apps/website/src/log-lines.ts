/** Turns what a container wrote into lines with a time and a level. */
import { logLines, logMemory, type LogEntry } from '@kloud/protocol/logs'

export type LogLevel = 'warn' | 'error'
export interface LogLine {
  /** Stays the same while the log grows. */
  id: number
  /** As it was written, with its time. */
  raw: string
  at: string
  source?: LogEntry['source']
  text: string
  level?: LogLevel
  /** Belongs to the line above it, such as a stack trace. */
  continued?: boolean
}

const colors = /\u001b\[[0-9;]*[A-Za-z]/g
// A level is a word in capitals, one in brackets, a field, or what a line
// starts with. "GET /error 200" and "0 errors" are neither.
const levels: [LogLevel, RegExp][] = [
  [
    'error',
    /\b(?:ERROR|ERR|FATAL|PANIC|CRITICAL|SEVERE)\b|\[(?:error|crit|alert|emerg|fatal)\]|\blevel["']?\s*[:=]\s*["']?(?:error|fatal|panic|critical|50|60)\b|^\s*(?:Uncaught )?(?:[A-Z]\w*Error|[A-Z]\w*Exception|[Ee]rror|[Ff]atal|[Pp]anic)\b(?=\s*[:[(])/,
  ],
  [
    'warn',
    /\b(?:WARN|WARNING)\b|\[warn(?:ing)?\]|\blevel["']?\s*[:=]\s*["']?(?:warn(?:ing)?|40)\b|^\s*(?:\(node:\d+\) )?(?:[Ww]arn(?:ing)?|\w*Warning)\b(?=\s*[:[(])/,
  ],
]

/** `before` is the line that these come after. */
export function readLog(entries: LogEntry[], before?: LogLine): LogLine[] {
  return entries.map(({ at, source, text: written }) => {
    const text = written.replace(colors, '')
    const level = levels.find(([, pattern]) => pattern.test(text))?.[0]
    const continued =
      !level &&
      !!before?.level &&
      before.source === source &&
      /^\s+\S|^\s*at /.test(text)
    return (before = {
      id: (before?.id ?? 0) + 1,
      raw: `${at} ${text}`,
      at,
      source,
      text,
      level: level ?? (continued ? before!.level : undefined),
      ...(continued && { continued }),
    })
  })
}

const mostText = 2 * 1024 * 1024
/** A log that only grows at its end, and forgets its oldest lines. */
export function logFeed() {
  const memory = logMemory()
  let lines: LogLine[] = []
  let size = 0
  return {
    /** The same list for as long as nothing is written. */
    get lines() {
      return lines
    },
    /** Where the log goes on after it was closed. What is there stays. */
    resume() {
      const since = memory.since
      memory.reread()
      return since
    },
    add(entries: LogEntry[]) {
      const added = readLog(entries.filter(memory.isNew), lines.at(-1))
      if (!added.length) return
      for (const { raw } of added) size += raw.length
      const all = [...lines, ...added]
      let first = Math.max(0, all.length - logLines.most)
      for (let i = 0; i < first; i++) size -= all[i]!.raw.length
      while (size > mostText && first < all.length - 1)
        size -= all[first++]!.raw.length
      lines = first ? all.slice(first) : all
    },
  }
}
