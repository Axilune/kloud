/** Turns what a container wrote into lines with a time and a level. */
export type LogLevel = 'warn' | 'error'
export interface LogLine {
  /** As it was written, with its time. */
  raw: string
  /** From Docker, if it was asked for. */
  at?: string
  text: string
  level?: LogLevel
  /** Belongs to the line above it, such as a stack trace. */
  continued?: boolean
}

const time = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)) ?/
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

export function readLog(output: string): LogLine[] {
  const lines: LogLine[] = []
  for (const raw of output.replace(/\r?\n$/, '').split(/\r?\n/)) {
    if (!raw && !lines.length) continue
    const at = time.exec(raw)?.[1]
    const text = (at ? raw.replace(time, '') : raw).replace(colors, '')
    const before = lines.at(-1)
    const level = levels.find(([, pattern]) => pattern.test(text))?.[0]
    const continued = !level && !!before?.level && /^\s+\S|^\s*at /.test(text)
    lines.push({
      raw: raw.replace(colors, ''),
      at,
      text,
      level: level ?? (continued ? before!.level : undefined),
      ...(continued && { continued }),
    })
  }
  return lines
}
