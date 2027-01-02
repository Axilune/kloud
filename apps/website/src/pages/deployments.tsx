import { Link } from '@tanstack/react-router'
import { ExternalLink, RotateCw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api, canBrowseConnectors } from '../api'
import { ErrorMessage, useLive, useNow } from '../components'
import { Callout } from '../components/callout'
import { CommitMenu } from '../components/commit-menu'
import { CopyButton } from '../components/copy-button'
import { SearchField } from '../components/search-field'
import { runState, StateIcon, StateMark } from '../components/state-mark'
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
import { ToggleGroup, ToggleGroupItem } from '../components/ui/toggle-group'
import { DeployLog, logLines } from '../deploy-log'
import { DeploySteps } from '../deploy-progress'
import {
  cancelDeployment,
  markSeen,
  startedBy,
  working,
  type Deployment,
  type DeploymentDetail,
  type DeploymentNow,
} from '../deployments'
import { Columns, Facts, Filters, Nothing, Page, Section } from '../page'
import { useAction } from '../use-action'
import {
  appHref,
  deployApp,
  duration,
  ownSpace,
  useWorkspace,
} from '../workspace'

const took = (row: Deployment, now: number) =>
  working(row)
    ? row.started
      ? `${duration(row.started, now)} so far`
      : ''
    : duration(row.started, row.finished)

const appOf = (row: Deployment) =>
  appHref({ type: 'service', project: row.project, slug: row.service })

/** The day and, for the last two, the time: "Today 09:42" or "31 Dec". */
export function dayAndTime(value: string, now = Date.now()) {
  const date = new Date(value)
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  const yesterday = new Date(start)
  yesterday.setDate(yesterday.getDate() - 1)
  const time = date.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  })
  if (date >= start) return `Today ${time}`
  if (date >= yesterday) return `Yesterday ${time}`
  return date.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() === start.getFullYear() ? {} : { year: 'numeric' }),
  })
}
const who = (row: Deployment) =>
  startedBy(row) === 'A push' ? 'after a push' : `by ${startedBy(row)}`

/** What runs right now, and what waits for the same server. */
function DeployingNow({
  rows,
  onChange,
}: {
  rows: DeploymentNow[]
  onChange: () => void
}) {
  const action = useAction(onChange)
  const cancel = (row: DeploymentNow, label: string) =>
    row.cancelling ? (
      <span className="text-[13px] text-muted-foreground">Cancelling</span>
    ) : (
      row.cancellable &&
      row.can_deploy && (
        <Button
          variant="ghost"
          size={row.status === 'queued' ? 'sm' : 'default'}
          disabled={!!action.busy}
          aria-label={`${label} ${row.name}`}
          onClick={() => void action.run('cancel', () => cancelDeployment(row))}
        >
          {label}
        </Button>
      )
    )
  return (
    <Section
      title="Now"
      description="One at a time per server. The next starts when this one is done."
    >
      <ErrorMessage message={action.error} />
      <Card size="flush" className="divide-y divide-border">
        {rows
          .filter((row) => row.status === 'running')
          .map((row) => (
            <div
              key={row.id}
              className="flex flex-col gap-[18px] px-5 py-[18px]"
            >
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="min-w-0 flex-[1_1_300px]">
                  <p className="flex items-center gap-[7px] text-[15px] font-semibold text-status-warning">
                    <StateIcon state="deploying" />
                    <Link
                      to={appOf(row)}
                      className="min-w-0 break-words hover:underline"
                    >
                      {row.name}
                      {row.server_name && ` on ${row.server_name}`}
                    </Link>
                  </p>
                  <p className="mt-[3px] ml-[18px] text-[13px] break-words text-muted-foreground">
                    {row.commit && (
                      <>
                        <CommitMenu
                          commit={row.commit}
                          url={row.commit_url}
                        />{' '}
                      </>
                    )}
                    {[row.message, who(row)].filter(Boolean).join(', ')}
                  </p>
                </div>
                {cancel(row, 'Cancel')}
                <Button asChild>
                  <Link
                    to="/deployments/$deploymentId"
                    params={{ deploymentId: row.id }}
                  >
                    Follow the log
                  </Link>
                </Button>
              </div>
              {!!row.steps.length && <DeploySteps steps={row.steps} />}
            </div>
          ))}
        {rows
          .filter((row) => row.status === 'queued')
          .map((row) => (
            <div
              key={row.id}
              className="flex flex-wrap items-center gap-2.5 px-5 py-3.5"
            >
              <p className="flex min-w-0 flex-[1_1_200px] items-center gap-[7px] text-[13px] font-medium">
                <StateIcon state="new" />
                <Link
                  to="/deployments/$deploymentId"
                  params={{ deploymentId: row.id }}
                  className="min-w-0 break-words hover:underline"
                >
                  {row.server_name ? `Next on ${row.server_name}` : 'Next'}:{' '}
                  {row.name}
                </Link>
              </p>
              <span className="min-w-0 text-[13px] break-words text-muted-foreground">
                {row.message ?? `Started ${who(row)}`}
              </span>
              {cancel(row, 'Remove')}
            </div>
          ))}
      </Card>
    </Section>
  )
}

/** A list of deployments that ended, each with the way to its log. */
function DeploymentTable({
  rows,
  spaces = false,
}: {
  rows: Deployment[]
  /** Whether the list covers more than one space. */
  spaces?: boolean
}) {
  const { list } = useWorkspace()
  const now = useNow(60000)
  return (
    <TableCard>
      <Table className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead>App and what changed</TableHead>
            <TableHead className="w-[14%] max-sm:hidden">Started by</TableHead>
            <TableHead className="w-[13%] max-desk:hidden">Server</TableHead>
            <TableHead className="w-[120px] max-sm:hidden">Result</TableHead>
            <TableHead className="w-[150px] max-sm:hidden">When</TableHead>
            <TableHead className="w-[76px]">
              <span className="sr-only">Log</span>
            </TableHead>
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
              !row.standalone && row.project_name,
              spaces && space,
            ].filter(Boolean)
            const worked = row.status === 'succeeded'
            return (
              <TableRow key={row.id}>
                <TableCell className="whitespace-normal">
                  <p className="break-words">
                    <Link
                      className="font-semibold hover:underline"
                      to={appOf(row)}
                    >
                      {row.name}
                    </Link>
                    {!!about.length && (
                      <span className="ml-2 text-[12.5px] text-dim">
                        {about.join(', ')}
                      </span>
                    )}
                  </p>
                  {(row.commit || row.message) && (
                    <p className="mt-0.5 text-[12.5px] break-words text-muted-foreground">
                      {row.message}{' '}
                      {row.commit && (
                        <CommitMenu commit={row.commit} url={row.commit_url} />
                      )}
                    </p>
                  )}
                  <p className="mt-0.5 text-[12.5px] text-dim sm:hidden">
                    {dayAndTime(row.created, now)}, {who(row)}
                  </p>
                  <StateMark
                    state={worked ? 'done' : state}
                    label={worked ? 'Worked' : label}
                    className="mt-1 sm:hidden"
                  />
                </TableCell>
                <TableCell className="truncate text-[13px] text-muted-foreground max-sm:hidden">
                  {startedBy(row)}
                </TableCell>
                <TableCell className="truncate text-[13px] text-muted-foreground max-desk:hidden">
                  {row.server_name}
                </TableCell>
                <TableCell className="max-sm:hidden">
                  <StateMark
                    state={worked ? 'done' : state}
                    label={worked ? 'Worked' : label}
                  />
                </TableCell>
                <TableCell className="text-[13px] text-muted-foreground max-sm:hidden">
                  <time
                    dateTime={row.created}
                    title={new Date(row.created).toLocaleString()}
                  >
                    {dayAndTime(row.created, now)}
                  </time>
                  {took(row, now) && (
                    <span className="block text-[12.5px] text-dim">
                      Took {took(row, now)}
                    </span>
                  )}
                </TableCell>
                <TableCell className="text-right">
                  <Button asChild size="sm">
                    <Link
                      to="/deployments/$deploymentId"
                      params={{ deploymentId: row.id }}
                      aria-label={`Log of ${row.name}, ${dayAndTime(row.created, now)}`}
                    >
                      Log
                    </Link>
                  </Button>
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
  const { list, space, spaces, refresh } = useWorkspace()
  const [wanted, setWanted] = useState<string>(),
    [app, setApp] = useState(''),
    [server, setServer] = useState(''),
    [result, setResult] = useState(''),
    [search, setSearch] = useState(''),
    [limit, setLimit] = useState(50),
    [turn, setTurn] = useState(0)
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
  const { data, error } = useLive<DeploymentList>(`/deployments?${query}`, turn)
  const { data: now } = useLive<DeploymentNow[]>('/deployments/now', turn)
  // The old list stays until the new one is there, so nothing jumps.
  const last = useRef<DeploymentList>(undefined)
  if (data) last.current = data
  const shown = data ?? last.current
  const running = (now ?? []).filter(
    (row) => working(row) && (!chosen || (row.space ?? ownSpace) === chosen),
  )
  const past = (shown?.deployments ?? []).filter((row) => !working(row))
  const needle = search.trim().toLowerCase()
  const rows = past.filter((row) =>
    [row.name, row.project_name, row.message, row.commit, startedBy(row)].some(
      (text) => text?.toLowerCase().includes(needle),
    ),
  )
  const filtered = !!(app || server || result || needle)
  return (
    <Page
      title="Deployments"
      lead="Every new version of your apps, and how it went."
      error={error}
    >
      {!!running.length && (
        <DeployingNow
          rows={running}
          onChange={() => {
            setTurn((n) => n + 1)
            refresh()
          }}
        />
      )}
      <Section title="All deployments">
        <Filters>
          <SearchField
            label="Find an app, commit or person"
            className="max-sm:col-span-2"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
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
          <ToggleGroup
            type="single"
            aria-label="Result"
            className="max-sm:col-span-2"
            value={result || 'all'}
            onValueChange={(value) =>
              value && setResult(value === 'all' ? '' : value)
            }
          >
            <ToggleGroupItem value="all">All</ToggleGroupItem>
            <ToggleGroupItem value="succeeded">Worked</ToggleGroupItem>
            <ToggleGroupItem value="failed">Failed</ToggleGroupItem>
          </ToggleGroup>
        </Filters>
        {!!rows.length && <DeploymentTable rows={rows} spaces={!chosen} />}
        {data && !rows.length && (
          <Nothing
            title={
              filtered ? 'No deployment matches that' : 'No deployments yet'
            }
          >
            {filtered ? (
              <Button
                onClick={() => {
                  setApp('')
                  setServer('')
                  setResult('')
                  setSearch('')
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
        {shown?.more && (
          <div className="flex flex-wrap items-center justify-center gap-3">
            {needle && (
              <span className="text-[13px] text-muted-foreground">
                Only the newest {limit} were searched.
              </span>
            )}
            <Button
              // The API sends no more than this.
              disabled={!data || limit >= 1000}
              onClick={() => setLimit(limit + 50)}
            >
              {data ? 'Show older ones' : 'Loading…'}
            </Button>
          </div>
        )}
      </Section>
    </Page>
  )
}

/** What an assistant needs to find out why it failed. */
const forAgent = (run: DeploymentDetail) =>
  [
    `The deployment of ${run.name}${run.server_name ? ` on ${run.server_name}` : ''} failed.`,
    run.commit &&
      `Commit: ${run.commit}${run.message ? ` (${run.message})` : ''}`,
    run.reason && `Reason: ${run.reason}`,
    `The end of its log:\n\n${logLines(run.log)
      .slice(-100)
      .map((line) => line.text)
      .join('\n')}`,
    'Find the cause and tell me what to change.',
  ]
    .filter(Boolean)
    .join('\n\n')

/** One deployment, while it runs and afterwards. */
export function DeploymentPage({ id }: { id: string }) {
  const { refresh, list, user } = useWorkspace()
  const [turn, setTurn] = useState(0)
  const now = useNow()
  const { data: run, error } = useLive<DeploymentDetail>(
    `/deployments/${id}`,
    turn,
  )
  const other = run?.live && run.live !== run.id ? run.live : null
  const { data: serving } = useLive<DeploymentDetail>(
    other && `/deployments/${other}`,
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
  const failed = run.status === 'failed'
  const base = `/projects/${run.project}/services/${run.service}`
  const space =
    list && list.spaces.length > 0
      ? (list.spaces.find((item) => item.id === run.space)?.name ??
        list.own_name)
      : undefined
  const time = took(run, now)
  const up =
    list?.apps.find(
      (app) => app.project === run.project && app.slug === run.service,
    )?.state === 'running'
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
      title={run.message ?? `Deployment of ${run.name}`}
      crumbs={[...crumbs, { label: run.name, to: appOf(run) }]}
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
      lead={
        <>
          {run.commit && (
            <>
              <CommitMenu commit={run.commit} url={run.commit_url} />,{' '}
            </>
          )}
          {run.commit ? 'started' : 'Started'} {who(run)},{' '}
          <time
            dateTime={run.created}
            title={new Date(run.created).toLocaleString()}
          >
            {dayAndTime(run.created, now).replace(/^[TY]/, (letter) =>
              letter.toLowerCase(),
            )}
          </time>
          .
          {run.started &&
            (working(run)
              ? ` It runs for ${duration(run.started, now)}`
              : ` It ran for ${time}`)}
          {run.started && `${run.server_name ? ` on ${run.server_name}` : ''}.`}
        </>
      }
      actions={
        <>
          {run.commit_url && (
            <Button asChild>
              <a href={run.commit_url} target="_blank" rel="noreferrer">
                Open the commit
                <ExternalLink aria-hidden="true" />
              </a>
            </Button>
          )}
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
              <RotateCw aria-hidden="true" />
              {failed ? 'Try again' : 'Deploy again'}
            </Button>
          )}
        </>
      }
      error={error}
    >
      {confirmationDialog}
      <ErrorMessage message={action.error} />
      {!!run.steps.length && run.status !== 'cancelled' && (
        <DeploySteps steps={run.steps} />
      )}
      {run.reason && failed && (
        <Callout
          tone="danger"
          title={run.reason}
          action={
            run.log && (
              <CopyButton
                variant="secondary"
                text={forAgent(run)}
                label="Copy for your AI agent"
              >
                Copy for your AI agent
              </CopyButton>
            )
          }
        >
          {other && up && 'The version before it is still running.'}
        </Callout>
      )}
      {run.reason && !failed && (
        <Callout tone="warning" title="Skipped">
          {run.reason}
        </Callout>
      )}
      <Columns
        side={
          <>
            <Section title="About it">
              <Card>
                <Facts
                  items={[
                    [
                      'App',
                      <Link
                        className="text-primary hover:underline"
                        to={appOf(run)}
                      >
                        {run.name}
                      </Link>,
                    ],
                    !!run.server_name && [
                      'Server',
                      run.server && canBrowseConnectors(user) ? (
                        <Link
                          className="text-primary hover:underline"
                          to="/servers/$serverId"
                          params={{ serverId: run.server }}
                        >
                          {run.server_name}
                        </Link>
                      ) : (
                        run.server_name
                      ),
                    ],
                    ['Started by', startedBy(run)],
                    !run.standalone && ['Project', run.project_name],
                    !!space && ['Space', space],
                    ['When', new Date(run.created).toLocaleString()],
                    !!time && [
                      'Took',
                      <span className="tabular-nums">{time}</span>,
                    ],
                  ]}
                />
              </Card>
            </Section>
            {serving && (
              <Section
                title={
                  !up
                    ? 'Last version that worked'
                    : replaced
                      ? 'Live now'
                      : 'Still live'
                }
              >
                <Card className="gap-1.5">
                  <Link
                    to="/deployments/$deploymentId"
                    params={{ deploymentId: serving.id }}
                    className="flex items-baseline gap-[7px] font-semibold text-status-success hover:underline"
                  >
                    <StateIcon state={up ? 'running' : 'done'} />
                    <span className="min-w-0 break-words">
                      {serving.message ?? `Deployment of ${serving.name}`}
                    </span>
                  </Link>
                  <p className="ml-[18px] text-[13px] text-muted-foreground">
                    {serving.commit && (
                      <>
                        <CommitMenu
                          commit={serving.commit}
                          url={serving.commit_url}
                        />{' '}
                      </>
                    )}
                    since{' '}
                    {new Date(
                      serving.finished ?? serving.created,
                    ).toLocaleString(undefined, {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    })}
                  </p>
                </Card>
              </Section>
            )}
          </>
        }
      >
        {run.log || working(run) ? (
          <DeployLog
            text={run.log}
            failed={failed}
            name={`${run.service}-${run.id.slice(0, 8)}`}
          />
        ) : (
          <Section title="Log">
            <Nothing title="The log of this deployment was not kept" />
          </Section>
        )}
      </Columns>
    </Page>
  )
}
