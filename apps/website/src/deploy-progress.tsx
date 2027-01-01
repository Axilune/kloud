import { StateIcon, type State } from './components/state-mark'

export interface RunStep {
  name: string
  title: string
  state: 'active' | 'done' | 'skipped' | 'waiting' | 'failed'
  seconds: number | null
}
const marks: Record<RunStep['state'], { mark: State; word: string }> = {
  active: { mark: 'deploying', word: 'Now' },
  done: { mark: 'running', word: 'Done' },
  skipped: { mark: 'stopped', word: 'Skipped' },
  waiting: { mark: 'new', word: 'Waiting' },
  failed: { mark: 'failed', word: 'Failed' },
}
export const seconds = (value: number) =>
  value < 60 ? `${value} s` : `${Math.floor(value / 60)} min ${value % 60} s`

/** Waiting for the server is a step only while it lasts. */
export function shownSteps(steps: RunStep[] = []) {
  return steps.filter(
    (step) => step.name !== 'queue' || step.state === 'active',
  )
}
/** The steps of one deployment, side by side, or stacked on a phone. */
export function DeploySteps({ steps }: { steps: RunStep[] }) {
  return (
    <ol className="m-0 grid list-none gap-x-2 gap-y-2.5 p-0 desk:auto-cols-fr desk:grid-flow-col">
      {shownSteps(steps).map((step) => (
        <li
          key={step.name}
          data-state={step.state}
          aria-current={step.state === 'active' ? 'step' : undefined}
          className="flex items-baseline gap-2.5 border-control max-desk:justify-between desk:flex-col desk:gap-1 desk:border-t-2 desk:pt-2.5 desk:data-[state=active]:border-status-info desk:data-[state=done]:border-status-success desk:data-[state=failed]:border-status-danger"
        >
          <span className="flex items-center gap-2 text-[13px] font-medium">
            <StateIcon state={marks[step.state].mark} />
            {step.title}
          </span>
          <span className="text-[13px] text-dim">
            {step.seconds === null
              ? marks[step.state].word
              : seconds(step.seconds)}
          </span>
        </li>
      ))}
    </ol>
  )
}
