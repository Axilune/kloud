import { useState } from 'react'

export interface Point {
  at: string
  value: number | null
}
/** One line over time. A gap stays a gap, for when nothing was measured. */
export function TimeChart({
  label,
  points,
  from,
  to,
  step,
  limit,
  format,
  detail,
}: {
  label: string
  points: Point[]
  from: number
  to: number
  /** Seconds between two points. */
  step: number
  /** The top of the chart, when there is a fixed one. */
  limit?: number | null
  format: (value: number) => string
  /** More to say about the point under the pointer. */
  detail?: (index: number) => string
}) {
  const [hover, setHover] = useState<number>()
  const known = points.flatMap((point, index) =>
    point.value === null
      ? []
      : [{ index, time: Date.parse(point.at), value: point.value }],
  )
  if (known.length < 2)
    return (
      <p className="flex h-[120px] items-center text-[13px] text-dim">
        Measuring. The line appears in a few minutes.
      </p>
    )
  const highest = Math.max(...known.map((point) => point.value))
  const top = limit || highest * 1.15 || 1
  const x = (time: number) => ((time - from) / (to - from)) * 100
  const y = (value: number) => 78 - (Math.min(value, top) / top) * 74
  const parts: (typeof known)[] = []
  for (const point of known) {
    const last = parts.at(-1)?.at(-1)
    if (last && point.time - last.time <= step * 2500) parts.at(-1)!.push(point)
    else parts.push([point])
  }
  const shown = hover === undefined ? undefined : known[hover]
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
        aria-label={`${label}, now ${format(known.at(-1)!.value)}, at most ${format(highest)}`}
        tabIndex={0}
        className="relative h-[120px] rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onPointerMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect()
          const time =
            from + ((event.clientX - box.left) / box.width) * (to - from)
          let nearest = 0
          known.forEach((point, index) => {
            if (
              Math.abs(point.time - time) <
              Math.abs(known[nearest]!.time - time)
            )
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
              Math.min(known.length - 1, (old ?? known.length) + move),
            ),
          )
        }}
      >
        <svg
          viewBox="0 0 100 80"
          preserveAspectRatio="none"
          className="absolute inset-0 size-full text-primary"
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
          {parts.map((part) => {
            const line = part
              .map(
                (point) =>
                  `${x(point.time).toFixed(2)},${y(point.value).toFixed(2)}`,
              )
              .join(' ')
            return (
              <g key={part[0]!.time}>
                <polygon
                  points={`${x(part[0]!.time).toFixed(2)},78 ${line} ${x(part.at(-1)!.time).toFixed(2)},78`}
                  fill="currentColor"
                  opacity="0.1"
                />
                <polyline
                  points={line}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            )
          })}
        </svg>
        {shown && (
          <>
            <span
              className="pointer-events-none absolute inset-y-0 w-px bg-muted-foreground"
              style={{ left: `${x(shown.time)}%` }}
            />
            <span
              className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card bg-primary"
              style={{
                left: `${x(shown.time)}%`,
                top: `${(y(shown.value) / 80) * 100}%`,
              }}
            />
            <span
              role="status"
              className="pointer-events-none absolute bottom-full z-10 mb-1 rounded-md border border-border bg-popover px-2.5 py-1.5 text-[12.5px] whitespace-nowrap shadow-lg"
              style={
                x(shown.time) > 50
                  ? { right: `${100 - x(shown.time)}%` }
                  : { left: `${x(shown.time)}%` }
              }
            >
              <b className="font-semibold">{format(shown.value)}</b>{' '}
              <span className="text-muted-foreground">
                {detail && `${detail(shown.index)}, `}
                {date(shown.time)}
              </span>
            </span>
          </>
        )}
      </div>
      <div className="col-start-2 mt-1.5 flex justify-between text-[12px] text-dim">
        <span>{date(from)}</span>
        <span>now</span>
      </div>
    </div>
  )
}
