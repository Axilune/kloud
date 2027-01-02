import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { StateIcon } from './state-mark'

/** A problem or a warning above the content, with what to do about it. */
export function Callout({
  tone,
  title,
  children,
  action,
}: {
  tone: 'warning' | 'danger'
  title: ReactNode
  children?: ReactNode
  /** Buttons on the right. */
  action?: ReactNode
}) {
  return (
    <div
      role="status"
      className={cn(
        'flex flex-wrap items-center gap-x-[18px] gap-y-2.5 rounded-xl border px-[18px] py-3.5',
        tone === 'danger'
          ? 'border-danger-border bg-danger-surface'
          : 'border-warning-border bg-warning-surface',
      )}
    >
      <div className="min-w-0 flex-[1_1_300px]">
        <p
          className={cn(
            'flex items-baseline gap-[7px] font-semibold break-words',
            tone === 'danger' ? 'text-status-danger' : 'text-status-warning',
          )}
        >
          <StateIcon state={tone === 'danger' ? 'failed' : 'warning'} />
          <span className="min-w-0">{title}</span>
        </p>
        {children && (
          <div className="mt-[3px] ml-[18px] text-[13px] leading-normal break-words text-muted-foreground">
            {children}
          </div>
        )}
      </div>
      {action && (
        <div className="flex flex-wrap items-center gap-2">{action}</div>
      )}
    </div>
  )
}
