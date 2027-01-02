import { Link } from '@tanstack/react-router'
import { X } from 'lucide-react'
import { StateIcon, type State } from './components/state-mark'
import { Button } from './components/ui/controls'
import { shownSteps, stepCount } from './deploy-progress'
import { markSeen, useSeen, working, type DeploymentNow } from './deployments'
import { cn } from '@/lib/utils'

export const stepOf = (row: DeploymentNow) =>
  row.cancelling
    ? 'Cancelling'
    : (shownSteps(row.steps).find((step) => step.state === 'active')?.title ??
      (row.status === 'queued' ? 'Waiting for the server' : 'Deploying'))

/** What to say about all of them together. Nothing to say is undefined. */
export function deploySummary(rows: DeploymentNow[]) {
  const running = rows.filter(working)
  const failed = rows.filter((row) => row.status === 'failed')
  const [first] = running.length ? running : failed.length ? failed : rows
  if (!first) return
  const many = (list: DeploymentNow[]) =>
    list.length === 1 ? list[0]!.name : `${list.length} apps`
  if (running.length)
    return {
      state: 'deploying' as State,
      title: 'Deployments',
      detail: `${running.length === 1 ? `${first.name}: ${stepOf(first)}` : `${running.length} running`}${failed.length ? `, ${failed.length} failed` : ''}`,
    }
  if (failed.length)
    return {
      state: 'failed' as State,
      title: 'Deployment failed',
      detail: many(failed),
    }
  return { state: 'running' as State, title: 'Deployed', detail: many(rows) }
}

/** Leaves out failures that were looked at. */
export function useDeploying(rows: DeploymentNow[] | undefined) {
  const seen = useSeen()
  return (rows ?? []).filter(
    (row) => row.status !== 'failed' || !seen.includes(row.id),
  )
}

/** Sits above the account while something is deployed, on every page. */
export function DeployIndicator({ rows }: { rows: DeploymentNow[] }) {
  const running = rows.filter(working).length
  if (!rows.length) return null
  // What still runs comes first, and the rest is on the page itself.
  const sorted = [...rows].sort(
    (a, b) => Number(working(b)) - Number(working(a)),
  )
  const shown = sorted.slice(0, 3)
  return (
    <section
      aria-label="Deployments now"
      className="rounded-lg border border-border bg-card"
    >
      <Link
        to="/deployments"
        className="flex items-center gap-2 rounded-t-lg px-3 pt-2.5 pb-1 text-[13px] font-semibold text-foreground hover:underline pointer-coarse:min-h-11"
      >
        Deployments
        {!!running && (
          <span
            aria-label={`${running} running`}
            className="ml-auto min-w-5 rounded-full bg-attention-warning px-1.5 text-center text-xs leading-5 font-semibold text-status-warning"
          >
            {running}
          </span>
        )}
      </Link>
      <ul
        role="status"
        className="m-0 flex list-none flex-col gap-0.5 p-1.5 pt-0"
      >
        {shown.map((row) => (
          <Item key={row.id} row={row} />
        ))}
      </ul>
      {rows.length > shown.length && (
        <p className="px-3 pb-2.5 text-[12.5px] text-dim">
          And {rows.length - shown.length} more
        </p>
      )}
    </section>
  )
}
function Item({ row }: { row: DeploymentNow }) {
  const busy = working(row)
  const failed = row.status === 'failed'
  const { at, ended, of } = stepCount(row.steps)
  return (
    <li className="relative flex items-center gap-1 rounded-sm hover:bg-hover">
      <Link
        to="/deployments/$deploymentId"
        params={{ deploymentId: row.id }}
        className="flex min-w-0 flex-1 flex-col gap-1.5 rounded-sm px-1.5 py-1.5 pointer-coarse:min-h-11 pointer-coarse:justify-center"
      >
        <span className="flex items-center gap-[7px] text-[13px]">
          <StateIcon state={busy ? 'deploying' : failed ? 'failed' : 'done'} />
          <span
            className={cn(
              'min-w-0 truncate font-semibold',
              busy
                ? 'text-status-warning'
                : failed
                  ? 'text-status-danger'
                  : 'text-foreground',
            )}
          >
            {row.name}
          </span>
          <span className="ml-auto max-w-[60%] shrink-0 truncate text-[12.5px] text-muted-foreground">
            {busy ? stepOf(row) : failed ? 'Failed' : 'Deployed'}
          </span>
        </span>
        {busy && of > 0 && (
          <span className="flex items-center gap-2.5">
            <span className="h-1 flex-1 overflow-hidden rounded-full bg-border">
              <span
                className="block h-full rounded-full bg-status-warning transition-[width]"
                style={{ width: `${((ended + 0.5) / of) * 100}%` }}
              />
            </span>
            <span className="text-xs text-dim">
              <span className="sr-only">Step </span>
              {at} of {of}
            </span>
          </span>
        )}
      </Link>
      {failed && (
        <Button
          variant="ghost"
          size="icon-sm"
          className="size-7 min-h-7"
          aria-label={`Dismiss ${row.name}`}
          onClick={() => markSeen(row.id)}
        >
          <X aria-hidden="true" />
        </Button>
      )}
    </li>
  )
}
