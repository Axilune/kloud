import { Link } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import {
  api,
  canBrowseConnectors,
  currentOrganization,
  type Connector,
} from '../api'
import { bytes, ErrorMessage, useLive } from '../components'
import { Meter } from '../components/meter'
import { MemoryTrend } from '../components/sparkline'
import {
  runState,
  StateIcon,
  stateLabel,
  StateMark,
} from '../components/state-mark'
import { Card, TableCard } from '../components/ui/card'
import { Button } from '../components/ui/controls'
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
  startedBy,
  working,
  type Deployment,
  type DeploymentNow,
} from '../deployments'
import { Columns, Facts, Nothing, Page, Row, RowList, Section } from '../page'
import { useAction } from '../use-action'
import {
  ago,
  appHref,
  attentionOf,
  ownSpace,
  useWorkspace,
  type AppRow,
  type AttentionItem,
} from '../workspace'
import { memory, type SpaceRow } from './space-usage'

export function NewButton() {
  const { space, list, projects } = useWorkspace()
  const allowed =
    space !== ownSpace ||
    list?.can_create_project ||
    projects.some((project) => project.can_create)
  return allowed ? (
    <Button asChild variant="primary">
      <Link to="/apps/new">
        <Plus aria-hidden="true" />
        New
      </Link>
    </Button>
  ) : null
}

export function HomePage() {
  const workspace = useWorkspace()
  const { user, space, apps, list, error } = workspace
  const attention = attentionOf(workspace, space)
  const own = space === ownSpace
  const manages = (own || !!user.servers?.length) && canBrowseConnectors(user)
  const { data: connectors } = useLive<Connector[]>(
    manages ? '/connectors' : null,
  )
  const [turn, setTurn] = useState(0)
  const { data: now } = useLive<DeploymentNow[]>('/deployments/now', turn)
  const { data: activity } = useLive<{ deployments: Deployment[] }>(
    `/deployments?space=${space}&limit=30`,
  )
  const { data: spaces } = useLive<{
    can_manage: boolean
    spaces: SpaceRow[]
  }>(own ? null : '/spaces')
  const mine = spaces?.spaces.find((item) => item.id === space)
  const servers = connectors?.filter((server) => !server.revoked) ?? []
  const online = servers.filter((server) => !server.stale)
  const databases = apps.filter((app) => app.type === 'database')
  const deploying = (now ?? []).filter(
    (row) => working(row) && (row.space ?? ownSpace) === space,
  )
  // What was deployed last is most likely what someone comes back for.
  const recent = [
    ...new Set(
      (activity?.deployments ?? []).map(
        (row) => `${row.project}/${row.service}`,
      ),
    ),
  ]
    .map((key) =>
      apps.find(
        (app) => app.type === 'service' && `${app.project}/${app.slug}` === key,
      ),
    )
    .filter((app) => app !== undefined)
  const shown = [...new Set([...recent, ...apps])].slice(0, 8)
  const waiting = attention.length + (user.email ? 0 : 1)
  const places = mine ? mine.servers : servers
  // Whoever opens a space of one or two apps first wants to know how it went.
  const last = own
    ? []
    : (activity?.deployments ?? [])
        .filter(
          (row, index, all) =>
            all.findIndex(
              (other) =>
                other.project === row.project && other.service === row.service,
            ) === index,
        )
        .slice(0, 5)
  const side = [
    mine && (
      <SpaceShare key="share" space={mine} mayChange={!!spaces?.can_manage} />
    ),
    !!servers.length && (
      <ServersCard key="servers" servers={servers} space={space} />
    ),
    !!databases.length && (
      <BackupsCard
        key="backups"
        databases={databases.length}
        problems={
          attention.filter(
            (item) =>
              item.app &&
              item.fixes.some((fix) => fix.open?.view === 'backups'),
          ).length
        }
        // The whole installation, so only for its administrators.
        operator={user.admin && own && currentOrganization() === 'default'}
      />
    ),
  ].filter(Boolean)
  const table = !!shown.length && (
    <>
      <Section
        title={own ? 'Your apps' : 'Apps'}
        action={<More to="/apps">All apps</More>}
      >
        <AppsTable apps={shown} />
      </Section>
      {!!last.length && (
        <Section
          title="Deployed last"
          action={<More to="/deployments">All deployments</More>}
        >
          <RowList>
            {last.map((row) => (
              <DeployedRow key={row.id} row={row} />
            ))}
          </RowList>
        </Section>
      )}
    </>
  )
  return (
    <Page
      title="Home"
      lead={
        list &&
        !!apps.length &&
        `${
          waiting
            ? `${waiting} ${waiting === 1 ? 'thing needs' : 'things need'} you.`
            : 'Nothing needs you.'
        } ${apps.filter((app) => app.state === 'running').length} of ${apps.length} ${
          apps.length === 1 ? 'app is' : 'apps are'
        } running${
          places.length
            ? ` on ${places.length === 1 ? places[0]!.name : `${places.length} servers`}`
            : ''
        }.`
      }
      actions={<NewButton />}
      error={error}
    >
      {!!waiting && (
        <Section title="Needs you">
          <RowList>
            {!user.email && (
              <Row
                icon={<StateIcon state="warning" />}
                title="Add your email address"
                detail="Usernames are going away. With an email address you can sign in and get invitations."
              >
                <Button asChild size="sm">
                  <Link to="/account/security">Add it</Link>
                </Button>
              </Row>
            )}
            {attention.map((item) => (
              <AttentionRow key={item.id} item={item} />
            ))}
          </RowList>
        </Section>
      )}
      {!!deploying.length && (
        <Section title="Deploying now">
          <Card size="flush" className="divide-y divide-border">
            {deploying.map((row) => (
              <DeployingNow
                key={row.id}
                row={row}
                onChange={() => setTurn((n) => n + 1)}
              />
            ))}
          </Card>
        </Section>
      )}
      {list && !apps.length && (
        <Nothing title="Nothing is running here yet">
          <p className="max-w-[52ch] text-[13px] text-muted-foreground">
            {manages && connectors && !online.length
              ? 'Connect a server first. Your apps run on it.'
              : 'Choose a Git repository, upload a site or start a database.'}
          </p>
          {manages && connectors && !online.length ? (
            <Button asChild variant="primary">
              <Link to="/servers">Connect a server</Link>
            </Button>
          ) : (
            <NewButton />
          )}
        </Nothing>
      )}
      {table && side.length ? (
        <Columns side={side}>{table}</Columns>
      ) : (
        table || side
      )}
    </Page>
  )
}

function More({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Button asChild variant="link" className="text-[13px] font-normal">
      <Link to={to}>{children}</Link>
    </Button>
  )
}

/** One deployment that runs, with its steps and the way to stop it. */
function DeployingNow({
  row,
  onChange,
}: {
  row: DeploymentNow
  onChange: () => void
}) {
  const action = useAction(onChange)
  return (
    <div className="flex min-w-0 flex-col gap-4 px-5 py-[18px]">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
        <div className="min-w-0 flex-[1_1_240px]">
          <Link
            to={appHref({
              type: 'service',
              project: row.project,
              slug: row.service,
            })}
            className="inline-flex max-w-full items-center gap-2 text-[15px] font-semibold hover:underline"
          >
            <StateIcon state="deploying" />
            <span className="truncate">{row.name}</span>
          </Link>
          <p className="mt-0.5 text-[13px] break-words text-muted-foreground">
            {[
              row.message,
              row.manual || row.kind === 'build'
                ? `by ${startedBy(row)}`
                : 'after a push',
            ]
              .filter(Boolean)
              .join(', ')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {row.cancelling ? (
            <span className="text-[13px] text-muted-foreground">
              Cancelling
            </span>
          ) : (
            row.cancellable &&
            row.can_deploy && (
              <Button
                variant="ghost"
                size="sm"
                disabled={!!action.busy}
                onClick={() =>
                  void action.run('cancel', () => cancelDeployment(row))
                }
              >
                Cancel
              </Button>
            )
          )}
          <Button asChild size="sm">
            <Link
              to="/deployments/$deploymentId"
              params={{ deploymentId: row.id }}
            >
              Follow the log
            </Link>
          </Button>
        </div>
      </div>
      <ErrorMessage message={action.error} />
      <DeploySteps steps={row.steps} />
    </div>
  )
}

function AppsTable({ apps }: { apps: AppRow[] }) {
  return (
    <TableCard>
      <Table className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead>App</TableHead>
            <TableHead className="w-[22%] max-sm:hidden">Server</TableHead>
            <TableHead className="w-[210px] max-sm:hidden">
              Memory, last hour
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {apps.map((app) => (
            <TableRow
              key={`${app.type}/${app.project}/${app.slug}`}
              className="relative"
            >
              <TableCell>
                <div className="flex items-center gap-[9px]">
                  <StateIcon state={app.state} />
                  <div className="min-w-0">
                    <Link
                      to={appHref(app)}
                      // The link covers the whole row.
                      className="block truncate font-semibold after:absolute after:inset-0 hover:underline"
                    >
                      {app.name}
                      <span className="sr-only">, {stateLabel(app.state)}</span>
                    </Link>
                    <span className="block truncate text-[12.5px] text-muted-foreground">
                      {app.state !== 'running' && `${stateLabel(app.state)}, `}
                      {app.addresses[0]?.label ?? app.kind}
                    </span>
                  </div>
                </div>
              </TableCell>
              <TableCell className="truncate text-muted-foreground max-sm:hidden">
                {app.servers.join(', ')}
              </TableCell>
              <TableCell className="max-sm:hidden">
                {app.state !== 'new' && <MemoryTrend app={app} />}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableCard>
  )
}

/** The latest deployment of one app, with the way to its log. */
function DeployedRow({ row }: { row: Deployment }) {
  const { state, label } = runState(row.status)
  return (
    <Row
      icon={<StateIcon state={state === 'running' ? 'done' : state} />}
      title={
        <Link
          to={appHref({
            type: 'service',
            project: row.project,
            slug: row.service,
          })}
          className="hover:underline"
        >
          {row.name}
          <span className="sr-only">, {label}</span>
        </Link>
      }
      detail={[
        row.message,
        row.manual || row.kind === 'build'
          ? `by ${startedBy(row)}`
          : 'after a push',
        working(row) ? 'now' : ago(row.finished ?? row.created),
      ]
        .filter(Boolean)
        .join(', ')}
    >
      <Button asChild size="sm">
        <Link to="/deployments/$deploymentId" params={{ deploymentId: row.id }}>
          {working(row) ? 'Follow the log' : 'Log'}
        </Link>
      </Button>
    </Row>
  )
}

/** What a space of a friend may use, and how much of it is taken. */
function SpaceShare({
  space,
  mayChange,
}: {
  space: SpaceRow
  mayChange: boolean
}) {
  const { used, limits } = space
  const amounts = limits.trusted
    ? []
    : [
        {
          label: 'Memory',
          value: used.memory_mb,
          limit: limits.memory_mb,
          text: `${memory(used.memory_mb)} of ${memory(limits.memory_mb)}`,
        },
        {
          label: 'Processor',
          value: used.cpus,
          limit: limits.cpus,
          text: `${Number(used.cpus.toFixed(2))} of ${limits.cpus} cores`,
        },
      ]
  const names = space.servers.map((item) => item.name).join(' and ')
  return (
    <Section
      title="What this space may use"
      action={
        mayChange && (
          <Button asChild size="sm">
            <Link to="/settings">Change</Link>
          </Button>
        )
      }
    >
      <Card>
        {amounts.map((item) => (
          <div key={item.label} className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-semibold">{item.label}</span>
              <span className="text-[13px] whitespace-nowrap text-muted-foreground">
                {item.text}
              </span>
            </div>
            <Meter
              label={item.label}
              text={item.text}
              value={item.value}
              limit={item.limit}
            />
          </div>
        ))}
        <Facts
          items={[
            [
              space.servers.length > 1 ? 'Servers' : 'Server',
              (names || 'None yet') +
                (limits.trusted && limits.all_servers
                  ? ', and every server connected later'
                  : ''),
            ],
            !limits.trusted && [
              'Addresses',
              [
                limits.domains.length && `Below ${limits.domains.join(' or ')}`,
                limits.own_domains && 'Own domains',
              ]
                .filter(Boolean)
                .join(', ') || 'None',
            ],
            limits.trusted && [
              'Trust',
              limits.admin
                ? 'Trusted, without limits. Manages the servers too'
                : 'Trusted, without limits',
            ],
          ]}
        />
      </Card>
    </Section>
  )
}

function ServersCard({
  servers,
  space,
}: {
  servers: Connector[]
  space: string
}) {
  const { data } = useLive<{
    servers:
      | {
          id: string
          now: { memory: number | null; memory_total: number } | null
        }[]
      | null
  }>(`/metrics?range=hour${space === ownSpace ? '' : `&space=${space}`}`)
  return (
    <Section title="Servers" action={<More to="/servers">All servers</More>}>
      <Card>
        {servers.slice(0, 6).map((server) => {
          const used = data?.servers?.find((item) => item.id === server.id)?.now
          const text =
            used && used.memory !== null
              ? `${(used.memory / 1073741824).toFixed(1)} of ${bytes(used.memory_total)}`
              : undefined
          return (
            <div key={server.id} className="flex flex-col gap-2">
              <div className="flex items-baseline justify-between gap-3">
                <Link
                  to="/servers/$serverId"
                  params={{ serverId: server.id }}
                  className="min-w-0 truncate font-semibold hover:underline"
                >
                  {server.name}
                </Link>
                {server.stale ? (
                  <StateMark
                    state={server.seen ? 'unreachable' : 'new'}
                    label={server.seen ? 'Offline' : 'Waiting for it'}
                  />
                ) : text ? (
                  <span className="text-[13px] whitespace-nowrap text-muted-foreground">
                    {text}
                  </span>
                ) : (
                  <StateMark state="running" label="Online" />
                )}
              </div>
              {!server.stale && text && (
                <Meter
                  label={`Memory of ${server.name}`}
                  text={text}
                  value={used!.memory!}
                  limit={used!.memory_total}
                />
              )}
            </div>
          )
        })}
      </Card>
    </Section>
  )
}

function BackupsCard({
  databases,
  problems,
  operator,
}: {
  databases: number
  problems: number
  operator: boolean
}) {
  const { data: kloud } = useLive<{
    settings: { enabled: boolean; time: string; s3: object | null } | null
  }>(operator ? '/kloud-backup' : null)
  const plan = kloud?.settings
  return (
    <Section title="Backups" action={<More to="/backups">All backups</More>}>
      <Card className="gap-1.5">
        <StateMark
          state={problems ? 'failed' : 'done'}
          label={
            problems
              ? `${problems} of ${databases} databases not backed up`
              : 'No failed backups'
          }
          className="whitespace-normal"
        />
        <p className="pl-[18px] text-[13px] text-muted-foreground">
          {databases} {databases === 1 ? 'database' : 'databases'}.
          {kloud &&
            (plan?.enabled
              ? ` Kloud itself too, at ${plan.time}${plan.s3 ? ', with a copy in S3' : ''}.`
              : ' Kloud itself is not backed up.')}
        </p>
      </Card>
    </Section>
  )
}

const views: Record<string, string | undefined> = {
  log: 'deployments',
  output: 'logs',
  domains: 'domains',
  source: 'settings',
  backups: 'backups',
  connect: 'connect',
}
export function AttentionRow({ item }: { item: AttentionItem }) {
  const { refresh, apps } = useWorkspace()
  const { busy, error, run } = useAction(refresh)
  return (
    <>
      <Row
        icon={
          <StateIcon state={item.level === 'problem' ? 'failed' : 'warning'} />
        }
        title={item.title}
        detail={
          <>
            {item.detail}
            {error && (
              <span role="alert" className="mt-1 block text-status-danger">
                {error}
              </span>
            )}
          </>
        }
      >
        {/* What helps most is first in the list, and sits on the right. */}
        {[...item.fixes].reverse().map((fix) => {
          const variant =
            fix !== item.fixes[0]
              ? 'ghost'
              : fix.request
                ? 'primary'
                : 'secondary'
          if (fix.request) {
            const { method, path, body, keyed } = fix.request
            return (
              <Button
                key={fix.label}
                variant={variant}
                size="sm"
                disabled={!!busy}
                onClick={() =>
                  void run(fix.label, () =>
                    api(
                      path,
                      method,
                      keyed
                        ? { ...body, request_key: crypto.randomUUID() }
                        : body,
                    ),
                  )
                }
              >
                {busy === fix.label ? 'Working…' : fix.label}
              </Button>
            )
          }
          const target = fix.open!
          // The database is named by its slug here, its page by its id.
          const database =
            target.app?.type === 'database'
              ? apps.find(
                  (app) =>
                    app.type === 'database' &&
                    app.project === target.app!.project &&
                    app.slug === target.app!.slug,
                )
              : undefined
          const to = target.deployment
            ? `/deployments/${target.deployment}`
            : target.kloud
              ? '/backups'
              : target.wildcards
                ? '/domains'
                : target.updates
                  ? '/manage'
                  : target.server
                    ? `/servers/${target.server}`
                    : target.app?.type === 'service'
                      ? appHref(target.app)
                      : target.app
                        ? database
                          ? appHref(database)
                          : '/backups'
                        : target.view === 'domains'
                          ? '/domains'
                          : '/servers'
          return (
            <Button key={fix.label} asChild variant={variant} size="sm">
              <Link
                to={to}
                search={
                  target.kloud
                    ? { tab: 'kloud' }
                    : target.wildcards
                      ? { tab: 'wildcards' }
                      : target.updates
                        ? { tab: 'updates' }
                        : target.server && target.view === 'storage'
                          ? { tab: 'storage' }
                          : (target.app?.type === 'service' || database) &&
                              target.view
                            ? { tab: views[target.view] }
                            : {}
                }
              >
                {fix.label}
              </Link>
            </Button>
          )
        })}
      </Row>
    </>
  )
}
