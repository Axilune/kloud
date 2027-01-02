import { cn } from '@/lib/utils'

/** How full something is. The color only changes when it gets tight. */
export function Meter({
  label,
  text,
  value,
  limit,
  className,
}: {
  label: string
  /** The same in words, such as "9.8 of 16 GB". */
  text: string
  value: number
  limit: number
  className?: string
}) {
  const part = limit > 0 ? Math.min(100, Math.max(0, (value / limit) * 100)) : 0
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuenow={Math.round(part)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuetext={text}
      className={cn(
        'h-[5px] w-full overflow-hidden rounded-full bg-border',
        className,
      )}
    >
      <div
        className={cn(
          'h-full rounded-full',
          part > 95
            ? 'bg-status-danger'
            : part > 85
              ? 'bg-status-warning'
              : 'bg-primary',
        )}
        style={{ width: `${part}%` }}
      />
    </div>
  )
}
