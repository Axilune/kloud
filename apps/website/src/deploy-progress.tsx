import { cn } from '@/lib/utils'

export interface RunStep {
  name: string
  title: string
  state: 'active' | 'done' | 'skipped' | 'waiting' | 'failed'
  seconds: number | null
}
export const seconds = (value: number) =>
  value < 60 ? `${value} s` : `${Math.floor(value / 60)} min ${value % 60} s`

/** Waiting for the server is a step only while it lasts. */
export function shownSteps(steps: RunStep[] = []) {
  return steps.filter(
    (step) => step.name !== 'queue' || step.state === 'active',
  )
}
/** Which step it is at, as Kloud does not know how long a step will take. */
export function stepCount(steps: RunStep[] = []) {
  const shown = shownSteps(steps)
  const ended = shown.filter((step) =>
    ['done', 'skipped'].includes(step.state),
  ).length
  return { at: Math.min(ended + 1, shown.length), ended, of: shown.length }
}
/** The steps of one deployment, side by side as long as they fit. */
export function DeploySteps({ steps }: { steps: RunStep[] }) {
  const shown = shownSteps(steps)
  const active = shown.findIndex((step) => step.state === 'active')
  const failed = shown.some((step) => step.state === 'failed')
  const word = (step: RunStep, index: number) => {
    const time = step.seconds === null ? undefined : seconds(step.seconds)
    switch (step.state) {
      case 'active':
        return time ? `Now, ${time}` : 'Now'
      case 'done':
        return time ?? 'Done'
      case 'failed':
        return time ? `Stopped after ${time}` : 'Failed'
      case 'skipped':
        return 'Skipped'
      case 'waiting':
        return failed
          ? 'Not reached'
          : active >= 0 && index === active + 1
            ? 'Next'
            : 'Waiting'
    }
  }
  return (
    <ol className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(92px,1fr))] gap-x-1 gap-y-3 p-0">
      {shown.map((step, index) => (
        <li
          key={step.name}
          data-state={step.state}
          aria-current={step.state === 'active' ? 'step' : undefined}
          className="min-w-0"
        >
          <div
            className={cn(
              'h-1 rounded-[2px] bg-control',
              step.state === 'done' && 'bg-primary',
              step.state === 'failed' && 'bg-status-danger',
              step.state === 'active' &&
                'bg-linear-to-r from-status-warning from-60% to-control to-60%',
            )}
          />
          <div
            className={cn(
              'mt-2 text-[13px] font-medium',
              ['active', 'failed'].includes(step.state) && 'font-semibold',
              ['waiting', 'skipped'].includes(step.state) && 'text-dim',
            )}
          >
            {step.title}
          </div>
          <div
            className={cn(
              'mt-px text-[12.5px] text-dim',
              step.state === 'active' && 'text-status-warning',
              step.state === 'failed' && 'text-status-danger',
            )}
          >
            {word(step, index)}
          </div>
        </li>
      ))}
    </ol>
  )
}
