import { cn } from '@/lib/utils'

export type State =
  | 'running'
  | 'deploying'
  | 'failed'
  | 'stopped'
  | 'unreachable'
  | 'warning'
  | 'new'
  | 'done'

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
    className: 'text-status-warning',
    path: 'M6 2a4 4 0 1 1-4 4',
  },
  failed: {
    label: 'Failed',
    className: 'text-status-danger',
    path: 'M6 1.2L11.2 10.6H.8Z',
    fill: true,
  },
  stopped: {
    label: 'Stopped',
    className: 'text-dim',
    path: 'M2.8 2h6.4a.8.8 0 0 1 .8.8v6.4a.8.8 0 0 1-.8.8H2.8a.8.8 0 0 1-.8-.8V2.8a.8.8 0 0 1 .8-.8Z',
  },
  unreachable: {
    label: 'Not reachable',
    className: 'text-status-warning',
    path: 'M6 1.2L11.2 10.6H.8Z',
  },
  warning: {
    label: 'Warning',
    className: 'text-status-warning',
    path: 'M6 1.2L11.2 10.6H.8Z',
  },
  new: {
    label: 'Not deployed',
    className: 'text-dim',
    path: 'M6 2a4 4 0 1 0 0 8a4 4 0 1 0 0-8',
  },
  /** Finished, where nothing keeps running. */
  done: {
    label: 'Done',
    className: 'text-status-success',
    path: 'M1.5 6.5l3 3 6-7',
  },
}

export const stateLabel = (state: State) => marks[state].label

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
        strokeWidth={['deploying', 'done'].includes(state) ? 2 : 1.6}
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
        'inline-flex items-center gap-[7px] text-[13px] font-medium whitespace-nowrap',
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
