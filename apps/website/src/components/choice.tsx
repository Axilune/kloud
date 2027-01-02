import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Button } from './ui/controls'

/** One of a few large options, such as what to add. Put them in `Choices`. */
export function Choice({
  icon: Icon,
  title,
  detail,
  chosen,
  disabled,
  onChoose,
}: {
  icon?: LucideIcon
  title: ReactNode
  detail?: ReactNode
  chosen: boolean
  disabled?: boolean
  onChoose: () => void
}) {
  return (
    <Button
      type="button"
      variant="choice"
      aria-pressed={chosen}
      disabled={disabled}
      onClick={onChoose}
      className="group/choice w-full items-start gap-3 text-left"
    >
      {Icon && (
        <Icon
          className="mt-px size-[18px] text-muted-foreground group-aria-pressed/choice:text-primary"
          aria-hidden="true"
        />
      )}
      <span className="min-w-0">
        <span className="block font-semibold">{title}</span>
        {detail && (
          <span className="mt-0.5 block text-[12.5px] leading-snug font-normal text-muted-foreground">
            {detail}
          </span>
        )}
      </span>
    </Button>
  )
}
export function Choices({
  label,
  className,
  children,
}: {
  label: string
  /** Layout only, such as a fixed number of columns. */
  className?: string
  children: ReactNode
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        'grid grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] gap-2.5',
        className,
      )}
    >
      {children}
    </div>
  )
}
