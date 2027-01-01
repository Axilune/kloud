import { Link } from '@tanstack/react-router'
import { useLive } from '../components'
import { runState, StateMark } from '../components/state-mark'
import { TableCard } from '../components/ui/card'
import { Nothing, Page } from '../page'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table'
import { ago, duration, useWorkspace } from '../workspace'

export interface ActivityRow {
  id: string
  project: string
  service: string
  name: string
  status: string
  created: string
  started: string | null
  finished: string | null
  commit: string | null
  manual: boolean
  actor: string | null
}
export function ActivityTable({ rows }: { rows: ActivityRow[] }) {
  return (
    <TableCard>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>App</TableHead>
            <TableHead>What happened</TableHead>
            <TableHead>By</TableHead>
            <TableHead className="max-sm:hidden">Took</TableHead>
            <TableHead>When</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const { state, label } = runState(row.status)
            return (
              <TableRow key={row.id}>
                <TableCell>
                  <Link
                    className="font-semibold hover:underline"
                    to="/projects/$projectSlug/applications/$appSlug"
                    params={{ projectSlug: row.project, appSlug: row.service }}
                    search={{ tab: 'deployments' }}
                  >
                    {row.name}
                  </Link>
                </TableCell>
                <TableCell>
                  <span className="flex flex-wrap items-center gap-x-2.5">
                    <StateMark
                      state={state}
                      label={row.status === 'succeeded' ? 'Deployed' : label}
                    />
                    {row.commit && (
                      <code className="text-[12.5px] text-dim">
                        {row.commit.slice(0, 7)}
                      </code>
                    )}
                  </span>
                </TableCell>
                <TableCell className="text-muted-foreground">
                  {row.actor ?? (row.manual ? 'Kloud' : 'A push')}
                </TableCell>
                <TableCell className="text-muted-foreground max-sm:hidden">
                  {duration(row.started, row.finished)}
                </TableCell>
                <TableCell className="whitespace-nowrap text-muted-foreground">
                  <time
                    dateTime={row.created}
                    title={new Date(row.created).toLocaleString()}
                  >
                    {ago(row.created)}
                  </time>
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </TableCard>
  )
}
export function ActivityPage() {
  const { projects } = useWorkspace()
  const { data, error } = useLive<ActivityRow[]>('/activity')
  const slugs = new Set(projects.map((project) => project.slug))
  const rows = data?.filter((row) => slugs.has(row.project))
  return (
    <Page title="Activity" error={error}>
      {rows?.length ? (
        <ActivityTable rows={rows} />
      ) : (
        rows && (
          <Nothing title="No deployments yet">
            <p className="text-[13px] text-muted-foreground">
              Every deployment of this space shows up here.
            </p>
          </Nothing>
        )
      )}
    </Page>
  )
}
