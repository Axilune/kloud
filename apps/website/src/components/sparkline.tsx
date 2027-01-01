import { bytes } from '../components'
import { cn } from '@/lib/utils'

/** Memory of the last hour. The dashed line is the limit, when there is one. */
export function Sparkline({
  values,
  limit,
  className,
}: {
  values: number[]
  limit?: number | null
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
  const close = !!limit && last > limit * 0.85
  return (
    <svg
      role="img"
      aria-label={`Memory in the last hour, now ${bytes(last)}${limit ? ` of ${bytes(limit)}` : ''}`}
      viewBox="0 0 100 26"
      preserveAspectRatio="none"
      className={cn(
        'h-[26px] w-[110px]',
        close ? 'text-status-warning' : 'text-status-neutral',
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
