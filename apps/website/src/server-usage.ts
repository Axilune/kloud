import { hasServer, type User } from './api'
import { bytes } from './components'
import { ownSpace } from './workspace'

/** What was used at one moment, by a server or by an app. */
export interface Moment {
  /** Percent: of all cores for a server, of one core for an app. */
  cpu: number | null
  memory: number | null
  disk: number | null
  rx: number
  tx: number
}
export interface ServerNow extends Moment {
  cores: number
  memory_total: number
  disk_total: number
}
export interface MeasuredServer {
  id: string
  name: string
  away: boolean
  now: ServerNow | null
}
export interface Metrics {
  /** Seconds between two moments. */
  step: number
  /** Null for people who do not manage the servers. */
  servers: MeasuredServer[] | null
  history: (Moment & { server: string | null; at: string })[]
  apps: (Moment & {
    id: string
    name: string
    kind: string
    server: string
    app: {
      type: 'service' | 'database'
      id?: string
      project: string
      slug: string
    } | null
  })[]
}
export const spans = { hour: 3600, day: 86400, month: 30 * 86400 }
export type Range = keyof typeof spans
export const rangeNames: Record<Range, string> = {
  hour: '1 hour',
  day: '1 day',
  month: '30 days',
}
/** Limited to the open space, unless this is about a whole server. */
export const metricsPath = (range: Range, space: string) =>
  `/metrics?range=${range}${space === ownSpace ? '' : `&space=${space}`}`
export const serverMetricsPath = (range: Range, space: string, user: User) =>
  metricsPath(range, hasServer(user, 'inventory.manage') ? ownSpace : space)

export const speed = (value: number) =>
  value < 1000
    ? '0 KB/s'
    : value < 1e6
      ? `${Math.round(value / 1000)} KB/s`
      : `${(value / 1e6).toFixed(1)} MB/s`
export const percent = (value: number) =>
  `${value.toFixed(value < 10 && value > 0 ? 1 : 0)}%`
export const cores = (value: number) => `${(value / 100).toFixed(2)} cores`
/** Such as "9.8 of 16.0 GiB". */
export const part = (value: number, total: number) => {
  const all = bytes(total)
  const used = bytes(value)
  const unit = all.split(' ')[1]
  return `${used.endsWith(` ${unit}`) ? used.split(' ')[0] : used} of ${all}`
}
/** From here on a server needs attention before it is full. */
export const tight = (value: number, total: number) =>
  total > 0 && value / total > 0.85
