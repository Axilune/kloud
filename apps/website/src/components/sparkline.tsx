import { bytes } from '../components'
import { cn } from '@/lib/utils'

/** Over the limit that someone set, or about to be stopped by a hard one. */
export const overMemory = (
  now: number,
  app: { memory_limit: number | null; memory_warning: number | null },
) =>
  app.memory_warning
    ? now > app.memory_warning
    : !!app.memory_limit && now >= app.memory_limit * 0.9
/** The line and the number next to each other. */
export function MemoryTrend({
  app,
}: {
  app: {
    memory: number | null
    memory_limit: number | null
    memory_warning: number | null
    trend: number[]
  }
}) {
  const now = app.memory ?? app.trend.at(-1)
  const over = now !== undefined && overMemory(now, app)
  return (
    <span className="flex items-center gap-2.5">
      <Sparkline
        values={app.trend}
        limit={app.memory_warning ?? app.memory_limit}
        over={over}
        className="w-[76px] shrink-0"
      />
      {app.memory !== null && app.trend.length > 1 && (
        <span
          className={cn(
            'text-[13px] font-semibold whitespace-nowrap tabular-nums',
            over ? 'text-status-danger' : 'text-status-success',
          )}
        >
          {bytes(app.memory)}
        </span>
      )}
    </span>
  )
}
/** Memory of the last hour. The dashed line is the limit, when there is one. */
export function Sparkline({
  values,
  limit,
  over,
  className,
}: {
  values: number[]
  limit?: number | null
  over?: boolean
  className?: string
}) {
  if (values.length < 2)
    return <span className="text-[13px] text-dim">No data yet</span>
  const top = Math.max(limit ?? 0, ...values) * 1.05 || 1
  const y = (value: number) => 24 - (value / top) * 22
  const points = values
    .map(
      (value, index) =>
        `${((index / (values.length - 1)) * 100).toFixed(1)},${y(value).toFixed(1)}`,
    )
    .join(' ')
  const last = values.at(-1)!
  return (
    <svg
      role="img"
      aria-label={`Memory in the last hour, now ${bytes(last)}${limit ? `, the limit is ${bytes(limit)}` : ''}${over ? ', too much' : ''}`}
      viewBox="0 0 100 26"
      preserveAspectRatio="none"
      className={cn(
        'h-[26px] w-[110px]',
        over ? 'text-status-danger' : 'text-status-success',
        className,
      )}
    >
      {!!limit && (
        <line
          x1="0"
          x2="100"
          y1={y(limit)}
          y2={y(limit)}
          className="stroke-dashed"
          strokeDasharray="3 3"
          vectorEffect="non-scaling-stroke"
        />
      )}
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}
