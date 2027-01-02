import type { DeployStep } from '@kloud/protocol/platform'

const titles: Record<DeployStep, string> = {
  fetch: 'Get the files',
  build: 'Build',
  start: 'Start the new version',
  check: 'Check that it works',
  switch: 'Send visitors to it',
}
const order = Object.keys(titles) as DeployStep[]
export interface ReportedStep {
  name: DeployStep
  at: string
}

/** The parts of one deployment, for a person who watches or fixes it. */
export function describeSteps(
  run: {
    status: string
    created: Date | string
    started: Date | string | null
    finished: Date | string | null
    steps: ReportedStep[]
  },
  builds: boolean,
) {
  const at = (value: Date | string) => new Date(value).getTime()
  const seconds = (from: number, to: number) =>
    Math.max(0, Math.round((to - from) / 1000))
  const running = run.status === 'running'
  const queued = {
    name: 'queue',
    title: 'Wait for the server',
    state:
      run.status === 'queued' ? 'active' : run.started ? 'done' : 'skipped',
    seconds: run.started ? seconds(at(run.created), at(run.started)) : null,
  }
  const reported = run.steps
  // A finished deployment shows what happened, one in progress also the rest.
  const last = reported.length
    ? order.indexOf(reported[reported.length - 1]!.name)
    : -1
  const names = order.filter(
    (name) =>
      reported.some((item) => item.name === name) ||
      ((running || run.status === 'queued') &&
        order.indexOf(name) > last &&
        (name !== 'build' || builds)),
  )
  return [
    queued,
    ...names.map((name) => {
      const index = reported.findIndex((item) => item.name === name)
      const next = reported[index + 1]
      const title = titles[name]
      if (index < 0) return { name, title, state: 'waiting', seconds: null }
      const state = next
        ? 'done'
        : running
          ? 'active'
          : run.status === 'failed'
            ? 'failed'
            : 'done'
      const end = next?.at ?? run.finished
      return {
        name,
        title,
        state,
        seconds: end ? seconds(at(reported[index]!.at), at(end)) : null,
      }
    }),
  ]
}

export const cancelledLog = 'Cancelled explicitly before execution'
/**
 * The status that people see. One that somebody stopped on purpose is stored as
 * failed, but is nothing to fix.
 */
export const runStatus = (run: string) =>
  `CASE WHEN ${run}.status='failed' AND ${run}.cancel_requested IS NOT NULL THEN 'cancelled' ELSE ${run}.status END`
/** Whether it can still be stopped, and whether that was asked for already. */
export const runCancelling = (run: string, connector: string) =>
  `(${run}.status='queued' OR (${run}.status='running' AND ${run}.applying IS NULL AND ${run}.cancel_requested IS NULL AND 'cancel-v1'=ANY(${connector}.capabilities))) IS TRUE AS cancellable,
   (${run}.status='running' AND ${run}.cancel_requested IS NOT NULL) AS cancelling`

/** Why a deployment failed, or why a push did not become one. */
export const runReason = (run: {
  status: string
  started: Date | string | null
  log: string
}) =>
  run.status === 'failed'
    ? failureReason(run.log)
    : run.status === 'skipped' && !run.started
      ? run.log.split('\n')[0] || null
      : null

/** The line of a log that says why a deployment failed. */
export function failureReason(log: string) {
  const lines = log
    // Terminal colors of build tools.
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/^Deployment failed\. Check host/.test(line))
  return (lines.at(-1) ?? 'The deployment failed without a message.').slice(
    0,
    300,
  )
}
