import { useState } from 'react'
import { cn } from '@/lib/utils'

export interface Point {
  at: string
  value: number | null
}
export interface Line {
  name: string
  points: Point[]
}
const colors = [
  'text-primary',
  'text-status-warning',
  'text-status-success',
  'text-status-danger',
  'text-dim',
]
/** After the last color they start again, and then the line is dashed. */
const look = (index: number) => ({
  color: colors[index % colors.length]!,
  dashed: index >= colors.length,
})
/** Lines over time. A gap stays a gap, for when nothing was measured. */
export function TimeChart({
  label,
  points,
  lines = [{ name: label, points: points ?? [] }],
  from,
  to,
  step,
  limit,
  format,
  detail,
  className = 'h-[120px]',
}: {
  label: string
  /** For a chart of one line. */
  points?: Point[]
  /** For more of them, with a legend below. */
  lines?: Line[]
  from: number
  to: number
  /** Seconds between two points. */
  step: number
  /** The top of the chart, when there is a fixed one. */
  limit?: number | null
  format: (value: number) => string
  /** More to say about the point under the pointer, in a chart of one line. */
  detail?: (index: number) => string
  /** The height. */
  className?: string
}) {
  const [hover, setHover] = useState<number>()
  const known = lines.map((line, index) => ({
    name: line.name,
    ...look(index),
    points: line.points.flatMap((point, index) =>
      point.value === null
        ? []
        : [{ index, time: Date.parse(point.at), value: point.value }],
    ),
  }))
  const legend = lines.length > 1 && (
    <ul className="m-0 mt-2.5 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-[12.5px] text-muted-foreground">
      {known.map((line) => (
        <li key={line.name} className="flex items-center gap-[7px]">
          <Swatch {...line} />
          {line.name}
        </li>
      ))}
    </ul>
  )
  if (!known.some((line) => line.points.length > 1))
    return (
      <div>
        <p className={cn('flex items-center text-[13px] text-dim', className)}>
          Measuring. The line appears in a few minutes.
        </p>
        {legend}
      </div>
    )
  const every = known.flatMap((line) => line.points)
  const highest = Math.max(...every.map((point) => point.value))
  const top = limit || highest * 1.15 || 1
  const times = [...new Set(every.map((point) => point.time))].sort(
    (a, b) => a - b,
  )
  const x = (time: number) => ((time - from) / (to - from)) * 100
  const y = (value: number) => 78 - (Math.min(value, top) / top) * 74
  const split = (points: typeof every) => {
    const parts: (typeof every)[] = []
    for (const point of points) {
      const last = parts.at(-1)?.at(-1)
      if (last && point.time - last.time <= step * 2500)
        parts.at(-1)!.push(point)
      else parts.push([point])
    }
    return parts
  }
  const time = hover === undefined ? undefined : times[hover]
  const shown =
    time === undefined
      ? []
      : known.flatMap((line) => {
          const point = line.points.find((item) => item.time === time)
          return point ? [{ ...line, point }] : []
        })
  const date = (time: number) =>
    new Date(time).toLocaleString(
      undefined,
      to - from > 2 * 86400000
        ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
        : { hour: '2-digit', minute: '2-digit' },
    )
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5">
      <div
        aria-hidden="true"
        className="flex flex-col justify-between text-right text-[12px] leading-none text-dim"
      >
        <span>{format(top)}</span>
        <span>{format(top / 2)}</span>
        <span>0</span>
      </div>
      <div
        role="img"
        aria-label={known
          .filter((line) => line.points.length)
          .map(
            (line) =>
              `${line.name}, now ${format(line.points.at(-1)!.value)}, at most ${format(Math.max(...line.points.map((point) => point.value)))}`,
          )
          .join('. ')}
        tabIndex={0}
        className={cn(
          'relative rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring',
          className,
        )}
        onPointerMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect()
          const at =
            from + ((event.clientX - box.left) / box.width) * (to - from)
          let nearest = 0
          times.forEach((item, index) => {
            if (Math.abs(item - at) < Math.abs(times[nearest]! - at))
              nearest = index
          })
          setHover(nearest)
        }}
        onPointerLeave={() => setHover(undefined)}
        onBlur={() => setHover(undefined)}
        onKeyDown={(event) => {
          const move = { ArrowLeft: -1, ArrowRight: 1 }[event.key]
          if (!move) return
          event.preventDefault()
          setHover((old) =>
            Math.max(
              0,
              Math.min(times.length - 1, (old ?? times.length) + move),
            ),
          )
        }}
      >
        <svg
          viewBox="0 0 100 80"
          preserveAspectRatio="none"
          className="absolute inset-0 size-full"
          aria-hidden="true"
        >
          {[4, 41, 78].map((line) => (
            <line
              key={line}
              x1="0"
              x2="100"
              y1={line}
              y2={line}
              className="stroke-border"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {known.map((line) =>
            split(line.points).map((part) => {
              const path = part
                .map(
                  (point) =>
                    `${x(point.time).toFixed(2)},${y(point.value).toFixed(2)}`,
                )
                .join(' ')
              return (
                <g key={`${line.name} ${part[0]!.time}`} className={line.color}>
                  {known.length === 1 && (
                    <polygon
                      points={`${x(part[0]!.time).toFixed(2)},78 ${path} ${x(part.at(-1)!.time).toFixed(2)},78`}
                      fill="currentColor"
                      opacity="0.1"
                    />
                  )}
                  <polyline
                    points={path}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeDasharray={line.dashed ? '4 4' : undefined}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    vectorEffect="non-scaling-stroke"
                  />
                </g>
              )
            }),
          )}
        </svg>
        {time !== undefined && (
          <>
            <span
              className="pointer-events-none absolute inset-y-0 w-px bg-muted-foreground"
              style={{ left: `${x(time)}%` }}
            />
            {shown.map((line) => (
              <span
                key={line.name}
                className={cn(
                  'pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card bg-current',
                  line.color,
                )}
                style={{
                  left: `${x(time)}%`,
                  top: `${(y(line.point.value) / 80) * 100}%`,
                }}
              />
            ))}
            <span
              role="status"
              className="pointer-events-none absolute bottom-full z-10 mb-1 flex flex-col gap-0.5 rounded-md border border-border bg-popover px-2.5 py-1.5 text-[12.5px] whitespace-nowrap shadow-lg"
              style={
                x(time) > 50
                  ? { right: `${100 - x(time)}%` }
                  : { left: `${x(time)}%` }
              }
            >
              {lines.length > 1 ? (
                <>
                  <span className="text-muted-foreground">{date(time)}</span>
                  {shown.map((line) => (
                    <span key={line.name} className="flex items-center gap-2">
                      <Swatch {...line} />
                      <span className="mr-3">{line.name}</span>
                      <b className="ml-auto font-semibold">
                        {format(line.point.value)}
                      </b>
                    </span>
                  ))}
                </>
              ) : (
                <span>
                  <b className="font-semibold">
                    {format(shown[0]!.point.value)}
                  </b>{' '}
                  <span className="text-muted-foreground">
                    {detail && `${detail(shown[0]!.point.index)}, `}
                    {date(time)}
                  </span>
                </span>
              )}
            </span>
          </>
        )}
      </div>
      <div className="col-start-2">
        <div className="mt-1.5 flex justify-between text-[12px] text-dim">
          <span>{date(from)}</span>
          <span>now</span>
        </div>
        {legend}
      </div>
    </div>
  )
}
function Swatch({ color, dashed }: { color: string; dashed: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-block w-3.5 shrink-0 border-t-2 border-current',
        dashed && 'border-dashed',
        color,
      )}
    />
  )
}
