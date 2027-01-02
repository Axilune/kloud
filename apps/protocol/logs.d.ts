import { z } from 'zod'
export interface LogEntry {
  at: string
  source?: 'stdout' | 'stderr'
  text: string
}
export type LogRequest =
  | { type: 'log-open'; id: string; container: string; since?: string }
  | { type: 'log-next'; id: string }
  | { type: 'log-close'; id: string }
export type LogEnd = 'removed' | 'busy' | 'unavailable'
export type LogReply =
  | { type: 'log-entries'; id: string; entries: LogEntry[] }
  | { type: 'log-end'; id: string; reason: LogEnd }
export interface LogMemory {
  readonly since: string | undefined
  reread(): void
  isNew(entry: LogEntry): boolean
}
export const logFollowCapability: 'logs-follow-v1'
export const logLines: { first: number; most: number }
export const logSinceSchema: z.ZodType<string>
export const logEntrySchema: z.ZodType<LogEntry>
export const logRequestSchema: z.ZodType<LogRequest>
export const logReplySchema: z.ZodType<LogReply>
export function logTime(at: string): bigint
export function readTimedLog(output: string): LogEntry[]
export function logMemory(): LogMemory
