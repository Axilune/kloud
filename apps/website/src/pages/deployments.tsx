import { Link } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { ErrorMessage, useLive, useNow } from '../components'
import { CommitMenu } from '../components/commit-menu'
import { runState, StateMark } from '../components/state-mark'
import { Card, TableCard } from '../components/ui/card'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { Button } from '../components/ui/controls'
import { SearchSelect } from '../components/ui/search-select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table'
import { DeploySteps } from '../deploy-progress'
import {
  cancelDeployment,
  markSeen,
  startedBy,
  working,
  type Deployment,
  type DeploymentDetail,
} from '../deployments'
import { Facts, Filters, Nothing, Page, Section } from '../page'
import { useAction } from '../use-action'
import { ago, deployApp, duration, ownSpace, useWorkspace } from '../workspace'

const took = (row: Deployment, now: number) =>
  working(row)
    ? row.started
      ? `${duration(row.started, now)} so far`
      : ''
    : duration(row.started, row.finished)

/** A list of deployments. Each row opens its own page. */
export function DeploymentTable({
  rows,
  spaces = false,
}: {
  rows: Deployment[]
  /** Whether the list covers more than one space. */
  spaces?: boolean
}) {
  const { list } = useWorkspace()
  const now = useNow()
  return (
    <TableCard>
      <Table className="max-sm:table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead>App</TableHead>
            <TableHead className="max-sm:w-[46%]">Result</TableHead>
            <TableHead className="max-sm:hidden">Started by</TableHead>
            <TableHead className="max-desk:hidden">Server</TableHead>
            <TableHead className="max-sm:hidden">Took</TableHead>
            <TableHead className="max-sm:hidden">When</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const { state, label } = runState(row.status)
            const space =
              list?.spaces.find((item) => item.id === row.space)?.name ??
              list?.own_name ??
              'Root Space'
            const about = [
              spaces && space,
              !row.standalone && row.project_name,
            ].filter(Boolean)
            return (
              <TableRow key={row.id} className="relative">
                <TableCell>
                  <Link
                    // The link covers the whole row.
                    className="font-semibold max-sm:block max-sm:truncate after:absolute after:inset-0 hover:underline"
                    to="/deployments/$deploymentId"
                    params={{ deploymentId: row.id }}
                  >
                    {row.name}
                  </Link>
                  {!!about.length && (
                    <span className="block text-[13px] text-dim">
                      {about.join(', ')}
                    </span>
                  )}
                  <span className="block truncate text-[13px] text-dim sm:hidden">
                    {ago(row.created, now)}, {startedBy(row)}
                  </span>
                </TableCell>
                <TableCell>
                  <StateMark
                    state={state}
                    label={
                      row.status === 'succeeded'
                        ? 'Deployed'
                        : row.cancelling
                          ? 'Cancelling'
                          : label
                    }
                  />
                  {(row.commit || row.message) && (
                    <span className="flex max-w-64 min-w-0 items-baseline gap-1.5 text-[13px] text-dim">
                      {row.commit && (
                        <CommitMenu commit={row.commit} url={row.commit_url} />
                      )}
                      <span
                        className="truncate"
                        title={row.message ?? undefined}
                      >
                        {row.message}
                      </span>
                    </span>
                  )}
                </TableCell>
                <TableCell className="text-muted-foreground max-sm:hidden">
                  {startedBy(row)}
                </TableCell>
                <TableCell className="text-muted-foreground max-desk:hidden">
                  {row.server_name}
                </TableCell>
                <TableCell className="whitespace-nowrap text-muted-foreground tabular-nums max-sm:hidden">
                  {took(row, now)}
                </TableCell>
                <TableCell className="whitespace-nowrap text-muted-foreground max-sm:hidden">
                  <time
                    dateTime={row.created}
                    title={new Date(row.created).toLocaleString()}
                  >
                    {ago(row.created, now)}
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

interface DeploymentList {
  deployments: Deployment[]
  more: boolean
  servers: { id: string; name: string }[]
}
export function DeploymentsPage() {
  const { list, space, spaces } = useWorkspace()
  const [wanted, setWanted] = useState<string>(),
    [app, setApp] = useState(''),
    [server, setServer] = useState(''),
    [result, setResult] = useState(''),
    [limit, setLimit] = useState(50)
  // Starts with the space that is open, like every other page.
  const chosen = wanted ?? space
  const slugs = new Map(list?.projects.map((item) => [item.slug, item]))
  const apps =
    list?.apps.filter(
      (item) =>
        item.type === 'service' &&
        (!chosen || (slugs.get(item.project)?.space ?? ownSpace) === chosen),
    ) ?? []
  const [project, service] = app.split('/')
  const query = new URLSearchParams({
    ...(chosen && { space: chosen }),
    ...(app && { project: project!, service: service! }),
    ...(server && { server }),
    ...(result && { result }),
    limit: String(limit),
  })
  const { data, error } = useLive<DeploymentList>(`/deployments?${query}`)
  // The old list stays until the new one is there, so nothing jumps.
  const last = useRef<DeploymentList>(undefined)
  if (data) last.current = data
  const shown = data ?? last.current
  const rows = shown?.deployments ?? []
  const running = rows.filter(working)
  const past = rows.filter((row) => !working(row))
  const filtered = !!(app || server || result)
  return (
    <Page title="Deployments" error={error}>
      <Filters>
        {spaces.length > 1 && (
          <SearchSelect
            aria-label="Space"
            value={chosen}
            onChange={(event) => {
              setWanted(event.target.value)
              setApp('')
            }}
          >
            <option value="">All spaces</option>
            {spaces.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </SearchSelect>
        )}
        <SearchSelect
          aria-label="App"
          value={app}
          onChange={(event) => setApp(event.target.value)}
        >
          <option value="">All apps</option>
          {apps.map((item) => {
            const home = slugs.get(item.project)
            return (
              <option
                key={`${item.project}/${item.slug}`}
                value={`${item.project}/${item.slug}`}
              >
                {home && !home.standalone
                  ? `${item.name} (${home.name})`
                  : item.name}
              </option>
            )
          })}
        </SearchSelect>
        {(shown?.servers.length ?? 0) > 1 && (
          <SearchSelect
            aria-label="Server"
            value={server}
            onChange={(event) => setServer(event.target.value)}
          >
            <option value="">All servers</option>
            {shown!.servers.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </SearchSelect>
        )}
        <SearchSelect
          aria-label="Result"
          value={result}
          onChange={(event) => setResult(event.target.value)}
        >
          <option value="">Any result</option>
          <option value="working">Deploying now</option>
          <option value="succeeded">Deployed</option>
          <option value="failed">Failed</option>
        </SearchSelect>
      </Filters>
      {!!running.length && (
        <Section title="Now">
          <DeploymentTable rows={running} spaces={!chosen} />
        </Section>
      )}
      {!!past.length && (
        <Section title={running.length ? 'Before' : undefined}>
          <DeploymentTable rows={past} spaces={!chosen} />
        </Section>
      )}
      {shown?.more && (
        <div className="flex justify-center">
          <Button disabled={!data} onClick={() => setLimit(limit + 50)}>
            {data ? 'Show older ones' : 'Loading…'}
          </Button>
        </div>
      )}
      {data && !rows.length && (
        <Nothing
          title={filtered ? 'No deployment matches that' : 'No deployments yet'}
        >
          {filtered ? (
            <Button
              onClick={() => {
                setApp('')
                setServer('')
                setResult('')
              }}
            >
              Clear the filters
            </Button>
          ) : (
            <p className="text-[13px] text-muted-foreground">
              Every deployment of this space shows up here, with its log.
            </p>
          )}
        </Nothing>
      )}
    </Page>
  )
}

/** One deployment, while it runs and afterwards. */
export function DeploymentPage({ id }: { id: string }) {
  const { refresh, list } = useWorkspace()
  const [turn, setTurn] = useState(0)
  const now = useNow()
  const { data: run, error } = useLive<DeploymentDetail>(
    `/deployments/${id}`,
    turn,
  )
  const action = useAction(() => {
    setTurn((n) => n + 1)
    refresh()
  })
  const { confirm, confirmationDialog } = useConfirmation()
  const ended = run && !working(run)
  useEffect(() => {
    if (ended) markSeen(id)
  }, [id, ended])
  const crumbs = [{ label: 'Deployments', to: '/deployments' }]
  if (!run)
    return (
      <Page title="Deployment" crumbs={crumbs} error={error}>
        {null}
      </Page>
    )
  const { state, label } = runState(run.status)
  const live = run.live === run.id
  const replaced = run.status === 'succeeded' && !live
  const base = `/projects/${run.project}/services/${run.service}`
  const space =
    list && list.spaces.length > 0
      ? (list.spaces.find((item) => item.id === run.space)?.name ??
        list.own_name)
      : undefined
  async function rollBack() {
    if (
      await confirm({
        title: 'Go back to this version?',
        description:
          'The code and settings of that version come back. Data in databases and storage stays as it is now.',
        actionLabel: 'Roll back',
      })
    )
      await action.run('deploy', () =>
        api(`${base}/deploy`, 'POST', {
          revision: run!.revision,
          rollback: run!.id,
          request_key: crypto.randomUUID(),
        }),
      )
  }
  return (
    <Page
      title={run.name}
      crumbs={crumbs}
      status={
        <StateMark
          state={replaced ? 'stopped' : state}
          label={
            replaced
              ? 'Replaced by a newer version'
              : run.cancelling
                ? 'Cancelling'
                : label
          }
        />
      }
      actions={
        <>
          <Button asChild>
            <Link
              to="/projects/$projectSlug/applications/$appSlug"
              params={{ projectSlug: run.project, appSlug: run.service }}
            >
              Open the app
            </Link>
          </Button>
          {run.can_deploy && run.cancellable && (
            <Button
              variant="destructive"
              disabled={!!action.busy}
              onClick={() =>
                void action.run('cancel', () => cancelDeployment(run))
              }
            >
              Cancel
            </Button>
          )}
          {run.can_deploy && replaced && run.kept && (
            <Button disabled={!!action.busy} onClick={() => void rollBack()}>
              Roll back to this
            </Button>
          )}
          {run.can_deploy && !working(run) && run.latest && !replaced && (
            <Button
              variant="primary"
              disabled={!!action.busy}
              onClick={() =>
                void action.run('deploy', () =>
                  deployApp(run.project, run.service),
                )
              }
            >
              {run.status === 'failed' ? 'Try again' : 'Deploy again'}
            </Button>
          )}
        </>
      }
      error={error}
    >
      {confirmationDialog}
      <ErrorMessage message={action.error} />
      {run.reason && (
        <section
          className={
            run.status === 'failed'
              ? 'flex flex-col gap-1 rounded-xl border border-status-danger/40 bg-attention/50 px-5 py-4'
              : 'flex flex-col gap-1 rounded-xl border border-border bg-card px-5 py-4'
          }
        >
          <h2>{run.status === 'failed' ? 'Why it failed' : 'Skipped'}</h2>
          <p className="break-words text-muted-foreground">{run.reason}</p>
        </section>
      )}
      {!!run.steps.length && run.status !== 'cancelled' && (
        <Card>
          <DeploySteps steps={run.steps} />
        </Card>
      )}
      <Card>
        <Facts
          items={[
            (!!run.commit || !!run.message) && [
              'Commit',
              <>
                {run.commit && (
                  <CommitMenu commit={run.commit} url={run.commit_url} />
                )}{' '}
                {run.message}
              </>,
            ],
            ['Started by', startedBy(run)],
            !!run.server_name && ['Server', run.server_name],
            !run.standalone && ['Project', run.project_name],
            !!space && ['Space', space],
            ['When', new Date(run.created).toLocaleString()],
            !!run.started && [
              'Took',
              <span className="tabular-nums">{took(run, now)}</span>,
            ],
          ]}
        />
      </Card>
      <Section title="Log">
        {run.log || working(run) ? (
          <DeployLog text={run.log} />
        ) : (
          <Nothing title="The log of this deployment was not kept" />
        )}
      </Section>
    </Page>
  )
}

/** Follows the end of the log until someone scrolls up. */
function DeployLog({ text }: { text: string }) {
  const box = useRef<HTMLPreElement>(null),
    follow = useRef(true)
  useEffect(() => {
    const element = box.current
    if (element && follow.current) element.scrollTop = element.scrollHeight
  }, [text])
  return (
    <pre
      ref={box}
      tabIndex={0}
      aria-label="Deployment log"
      onScroll={(event) => {
        const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
        follow.current = scrollHeight - scrollTop - clientHeight < 40
      }}
      className="max-h-[70dvh] min-h-32 overflow-auto rounded-lg border border-border bg-card p-4 font-mono text-[12.5px] leading-relaxed break-words whitespace-pre-wrap"
    >
      {text || 'Waiting for the server…'}
    </pre>
  )
}
