import { cn } from '@/lib/utils'

export type State =
  | 'running'
  | 'deploying'
  | 'failed'
  | 'stopped'
  | 'unreachable'
  | 'warning'
  | 'new'

const marks: Record<
  State,
  { label: string; className: string; path: string; fill?: boolean }
> = {
  running: {
    label: 'Running',
    className: 'text-status-success',
    path: 'M6 1.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 1 0 0-9',
    fill: true,
  },
  deploying: {
    label: 'Deploying',
    className: 'text-status-info',
    path: 'M6 1.5a4.5 4.5 0 1 1-4.5 4.5',
  },
  failed: {
    label: 'Failed',
    className: 'text-status-danger',
    path: 'M2.2 2.2l7.6 7.6M9.8 2.2l-7.6 7.6',
  },
  stopped: {
    label: 'Stopped',
    className: 'text-status-neutral',
    path: 'M6 1.8a4.2 4.2 0 1 0 0 8.4a4.2 4.2 0 1 0 0-8.4',
  },
  unreachable: {
    label: 'Not reachable',
    className: 'text-status-warning',
    path: 'M6 1.6L11 10.4H1Z',
  },
  warning: {
    label: 'Warning',
    className: 'text-status-warning',
    path: 'M6 1.6L11 10.4H1Z',
  },
  new: {
    label: 'Not deployed',
    className: 'text-dim',
    path: 'M6 1.8a4.2 4.2 0 1 0 0 8.4a4.2 4.2 0 1 0 0-8.4',
  },
}

/** The shape and the word say the same as the colour. */
export function StateIcon({
  state,
  className,
}: {
  state: State
  className?: string
}) {
  const mark = marks[state]
  return (
    <svg
      viewBox="0 0 12 12"
      aria-hidden="true"
      className={cn(
        'size-[11px] shrink-0',
        mark.className,
        state === 'deploying' && 'animate-spin [animation-duration:1.6s]',
        className,
      )}
    >
      <path
        d={mark.path}
        fill={mark.fill ? 'currentColor' : 'none'}
        stroke={mark.fill ? 'none' : 'currentColor'}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
export function StateMark({
  state,
  label,
  className,
}: {
  state: State
  label?: string
  className?: string
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-[7px] text-[13px] whitespace-nowrap',
        marks[state].className,
        className,
      )}
    >
      <StateIcon state={state} />
      {label ?? marks[state].label}
    </span>
  )
}
/** The state of a deployment, not of the app it belongs to. */
export function runState(status: string): { state: State; label: string } {
  switch (status) {
    case 'succeeded':
      return { state: 'running', label: 'Live' }
    case 'queued':
      return { state: 'deploying', label: 'Waiting' }
    case 'running':
      return { state: 'deploying', label: 'Deploying' }
    case 'failed':
      return { state: 'failed', label: 'Failed' }
    case 'skipped':
      return { state: 'stopped', label: 'Skipped' }
    case 'cancelled':
      return { state: 'stopped', label: 'Cancelled' }
    default:
      return { state: 'stopped', label: status }
  }
}
