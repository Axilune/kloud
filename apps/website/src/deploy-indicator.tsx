import { Link, useLocation } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { ErrorMessage, useNow } from './components'
import { StateIcon, type State } from './components/state-mark'
import { Button } from './components/ui/controls'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from './components/ui/popover'
import { shownSteps } from './deploy-progress'
import {
  cancelDeployment,
  markSeen,
  startedBy,
  useSeen,
  working,
  type DeploymentNow,
} from './deployments'
import { useAction } from './use-action'
import { duration, useWorkspace } from './workspace'

const stepOf = (row: DeploymentNow) =>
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
export function DeployIndicator({
  rows,
  onDone,
}: {
  rows: DeploymentNow[]
  onDone: () => void
}) {
  const [open, setOpen] = useState(false)
  const pathname = useLocation({ select: (location) => location.pathname })
  useEffect(() => setOpen(false), [pathname])
  const summary = deploySummary(rows)
  if (!summary) return null
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          className="h-auto w-full justify-start gap-2.5 px-2.5 py-1.5 text-left"
        >
          <span className="flex w-[26px] shrink-0 justify-center">
            <StateIcon
              state={summary.state}
              className={
                summary.state === 'deploying'
                  ? 'size-3.5 text-status-warning'
                  : 'size-3.5'
              }
            />
          </span>
          <span className="flex min-w-0 flex-col" role="status">
            <span
              className={
                summary.state === 'failed'
                  ? 'font-semibold text-status-danger'
                  : summary.state === 'deploying'
                    ? 'font-semibold text-status-warning'
                    : 'font-semibold text-status-success'
              }
            >
              {summary.title}
            </span>
            <span className="truncate text-[12.5px] font-normal text-dim">
              {summary.detail}
            </span>
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        className="max-h-[70dvh] w-[360px] overflow-y-auto"
      >
        <ul className="m-0 flex list-none flex-col divide-y divide-border p-0">
          {rows.map((row) => (
            <Item key={row.id} row={row} onDone={onDone} />
          ))}
        </ul>
        <div className="border-t border-border p-2">
          <Button asChild variant="ghost" className="w-full">
            <Link to="/deployments">All deployments</Link>
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
function Item({ row, onDone }: { row: DeploymentNow; onDone: () => void }) {
  const { list } = useWorkspace()
  const now = useNow()
  const action = useAction(onDone)
  const space = list?.spaces.length
    ? (list.spaces.find((item) => item.id === row.space)?.name ?? list.own_name)
    : undefined
  const busy = working(row)
  return (
    <li className="flex flex-col gap-1 px-4 py-3">
      <div className="flex items-baseline gap-2.5">
        <StateIcon
          state={
            busy ? 'deploying' : row.status === 'failed' ? 'failed' : 'running'
          }
          className={busy ? 'text-status-warning' : undefined}
        />
        <Link
          to="/deployments/$deploymentId"
          params={{ deploymentId: row.id }}
          className="min-w-0 flex-1 truncate font-semibold hover:underline"
        >
          {row.name}
        </Link>
        <span className="shrink-0 text-[13px] text-dim tabular-nums">
          {busy
            ? duration(row.started ?? row.created, now)
            : duration(row.started, row.finished)}
        </span>
      </div>
      <p className="pl-[21px] text-[13px] break-words text-muted-foreground">
        {busy ? stepOf(row) : row.status === 'failed' ? 'Failed' : 'Deployed'}
        {' · '}
        {[space, row.server_name, startedBy(row)].filter(Boolean).join(', ')}
      </p>
      <ErrorMessage message={action.error} />
      <div className="flex gap-1 pl-[9px]">
        <Button asChild variant="ghost">
          <Link
            to="/deployments/$deploymentId"
            params={{ deploymentId: row.id }}
          >
            {busy ? 'Watch the log' : 'See the log'}
          </Link>
        </Button>
        {row.cancellable && row.can_deploy && (
          <Button
            variant="ghost"
            disabled={!!action.busy}
            onClick={() =>
              void action.run('cancel', () => cancelDeployment(row))
            }
          >
            Cancel
          </Button>
        )}
        {row.status === 'failed' && (
          <Button variant="ghost" onClick={() => markSeen(row.id)}>
            Dismiss
          </Button>
        )}
      </div>
    </li>
  )
}
