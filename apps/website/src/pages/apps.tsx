import { Link, useNavigate } from '@tanstack/react-router'
import { Ellipsis, Plus } from 'lucide-react'
import { useState } from 'react'
import { ErrorMessage } from '../components'
import { SearchField } from '../components/search-field'
import { MemoryTrend } from '../components/sparkline'
import { StateIcon, stateLabel } from '../components/state-mark'
import { TableCard } from '../components/ui/card'
import { Button } from '../components/ui/controls'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu'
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
import { activeTab, Nothing, Page, Section } from '../page'
import { useAction } from '../use-action'
import {
  ago,
  appHref,
  attentionOf,
  deployApp,
  operateApp,
  useWorkspace,
  type AppRow,
  type ProjectRow,
} from '../workspace'
import { NewButton } from './home'
import { ProjectMenu } from './delete-project'
import { NewProjectButton } from './project-dialog'

const kinds = [
  { id: 'all', label: 'All' },
  { id: 'apps', label: 'Apps' },
  { id: 'databases', label: 'Databases' },
  { id: 'attention', label: 'Need attention' },
]
const orders = {
  project: 'Group by project',
  server: 'Group by server',
  list: 'One list',
}
type Order = keyof typeof orders
const orderKey = 'kloud-apps-order'
function savedOrder(): Order {
  try {
    const order = localStorage.getItem(orderKey)
    if (order && order in orders) return order as Order
  } catch {
    /* Then it starts with the projects. */
  }
  return 'project'
}
const count = (number: number, one: string, many: string) =>
  `${number} ${number === 1 ? one : many}`

/** Such as "9 apps and databases in 2 projects, and 4 on their own." */
function summary(apps: AppRow[], projects: ProjectRow[]) {
  const alone = new Set(
    projects.filter((item) => item.standalone).map((item) => item.slug),
  )
  const single = apps.filter((app) => alone.has(app.project)).length
  const grouped = apps.length - single
  const things = (number: number) =>
    count(number, 'app or database', 'apps and databases')
  if (!grouped) return `${things(single)}.`
  return `${things(grouped)} in ${count(projects.length - alone.size, 'project', 'projects')}${
    single ? `, and ${single} on ${single === 1 ? 'its' : 'their'} own` : ''
  }.`
}

export function AppsPage({ tab: wanted }: { tab?: string }) {
  const workspace = useWorkspace()
  const { apps, projects, list, error, refresh, space } = workspace
  const navigate = useNavigate()
  const [filter, setFilter] = useState(''),
    [order, setOrder] = useState(savedOrder)
  const action = useAction(refresh)
  const kind = activeTab(kinds, wanted)
  const standalone = new Set(
    projects.filter((item) => item.standalone).map((item) => item.slug),
  )
  const troubled = new Set(
    attentionOf(workspace, space).flatMap((item) =>
      item.app ? [`${item.app.project}/${item.app.slug}`] : [],
    ),
  )
  const text = filter.trim().toLowerCase()
  const shown = apps.filter(
    (app) =>
      (kind === 'all' ||
        (kind === 'attention'
          ? ['failed', 'unreachable'].includes(app.state) ||
            troubled.has(`${app.project}/${app.slug}`)
          : (app.type === 'database') === (kind === 'databases'))) &&
      [
        app.name,
        app.slug,
        app.kind,
        ...app.servers,
        ...app.addresses.map((item) => item.label),
      ].some((value) => value.toLowerCase().includes(text)),
  )
  const groups = projects
    .filter((project) => !project.standalone)
    .map((project) => ({
      project,
      apps: shown.filter((app) => app.project === project.slug),
    }))
    // An empty project shows up as long as nothing is filtered.
    .filter((group) => group.apps.length || (!text && kind === 'all'))
  const single = shown.filter((app) => standalone.has(app.project))
  const servers = [...new Set(shown.map((app) => app.servers.join(', ')))].sort(
    // What has no server yet comes last.
    (a, b) => Number(!a) - Number(!b) || a.localeCompare(b),
  )
  const show = (id: string) =>
    void navigate({
      to: '/apps',
      search: id === 'all' ? {} : { tab: id },
      replace: true,
    })
  return (
    <Page
      title="Apps"
      lead={!!apps.length && summary(apps, projects)}
      actions={
        <>
          <NewProjectButton />
          <NewButton />
        </>
      }
      error={error}
    >
      <ErrorMessage message={action.error} />
      {!!apps.length && (
        <div className="flex flex-wrap items-center gap-2.5">
          <SearchField
            label="Filter by name, address or server"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          <ToggleGroup
            type="single"
            aria-label="What to show"
            value={kind}
            onValueChange={(id) => id && show(id)}
          >
            {kinds.map((item) => (
              <ToggleGroupItem key={item.id} value={item.id}>
                {item.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <SearchSelect
            aria-label="Order of the list"
            className="w-[180px] sm:ml-auto [&_.ui-search-select]:h-9"
            value={order}
            onChange={(event) => {
              const next = event.target.value as Order
              setOrder(next)
              try {
                localStorage.setItem(orderKey, next)
              } catch {
                /* It then lasts until the page is closed. */
              }
            }}
          >
            {Object.entries(orders).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </SearchSelect>
          <span role="status" className="sr-only">
            {shown.length} of {apps.length} shown
          </span>
        </div>
      )}
      {list && !apps.length && !groups.length && (
        <Nothing title="No apps yet">
          <NewButton />
        </Nothing>
      )}
      {!!apps.length && !shown.length && !groups.length && (
        <Nothing
          title={
            text
              ? 'No app matches that'
              : kind === 'attention'
                ? 'Nothing needs attention'
                : 'Nothing of this kind yet'
          }
        >
          {text || kind === 'attention' ? (
            <Button
              onClick={() => {
                setFilter('')
                show('all')
              }}
            >
              Show everything
            </Button>
          ) : (
            <NewButton />
          )}
        </Nothing>
      )}
      {order === 'project' &&
        groups.map(({ project, apps: rows }) => (
          <Section
            key={project.slug}
            title={
              <Link
                to="/projects/$projectSlug"
                params={{ projectSlug: project.slug }}
                className="hover:underline"
              >
                {project.name}
              </Link>
            }
            action={
              <div className="flex flex-wrap items-center gap-2">
                {project.can_create && (
                  <Button asChild variant="outline" size="sm">
                    <Link to="/apps/new" search={{ project: project.slug }}>
                      <Plus aria-hidden="true" />
                      Add to project
                    </Link>
                  </Button>
                )}
                <ProjectMenu project={project} />
              </div>
            }
          >
            {rows.length ? (
              <AppTable apps={rows} action={action} />
            ) : (
              <p className="text-[13px] text-dim">
                Nothing in this project yet.
              </p>
            )}
          </Section>
        ))}
      {order === 'project' && !!single.length && (
        <Section title={groups.length ? 'On their own' : undefined}>
          <AppTable apps={single} action={action} />
        </Section>
      )}
      {order === 'server' &&
        servers.map((server) => (
          <Section key={server} title={server || 'Not on a server yet'}>
            <AppTable
              apps={shown.filter((app) => app.servers.join(', ') === server)}
              action={action}
            />
          </Section>
        ))}
      {order === 'list' && !!shown.length && (
        <AppTable apps={shown} action={action} />
      )}
    </Page>
  )
}

function lastDeployed(app: AppRow) {
  if (!app.deployed) return ''
  if (['queued', 'running'].includes(app.deployment ?? '')) return 'Now'
  const when = ago(app.deployed)
  return app.deployment === 'failed'
    ? `Failed ${when}`
    : app.deployment === 'cancelled'
      ? `Cancelled ${when}`
      : when.charAt(0).toUpperCase() + when.slice(1)
}

export function AppTable({
  apps,
  action,
  mayTag,
  onTag,
}: {
  apps: AppRow[]
  action: ReturnType<typeof useAction>
  mayTag?: (app: AppRow) => boolean
  /** Adds the tag of an app to its menu, for whoever may change it. */
  onTag?: (app: AppRow) => void
}) {
  return (
    <TableCard>
      <Table className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead>App</TableHead>
            <TableHead className="w-[13%] max-desk:hidden">Server</TableHead>
            <TableHead className="w-[210px] max-desk:hidden">
              Memory, last hour
            </TableHead>
            <TableHead className="w-[8%] max-desk:hidden">CPU</TableHead>
            <TableHead className="w-[17%] max-desk:hidden">
              Last deployed
            </TableHead>
            <TableHead className="w-16">
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {apps.map((app) => (
            <TableRow key={`${app.type}/${app.project}/${app.slug}`}>
              <TableCell>
                <div className="flex items-center gap-3">
                  <StateIcon state={app.state} />
                  <div className="min-w-0">
                    <Link
                      to={appHref(app)}
                      className="block truncate font-semibold hover:underline"
                      title={app.name}
                    >
                      {app.name}
                      <span className="sr-only">, {stateLabel(app.state)}</span>
                    </Link>
                    <span className="block truncate text-[12.5px] text-muted-foreground">
                      {app.state !== 'running' && `${stateLabel(app.state)}, `}
                      <AppAddress app={app} />
                    </span>
                  </div>
                </div>
              </TableCell>
              <TableCell className="break-words whitespace-normal max-desk:hidden">
                {app.servers.join(', ')}
              </TableCell>
              <TableCell className="max-desk:hidden">
                {app.state === 'stopped' ? (
                  <span className="text-[13px] text-muted-foreground">
                    Not running
                  </span>
                ) : (
                  app.state !== 'new' && <MemoryTrend app={app} />
                )}
              </TableCell>
              <TableCell className="tabular-nums max-desk:hidden">
                {app.cpu !== null &&
                  `${app.cpu.toFixed(app.cpu < 10 ? 1 : 0)}%`}
              </TableCell>
              <TableCell className="truncate text-[13px] text-muted-foreground max-desk:hidden">
                {lastDeployed(app)}
              </TableCell>
              <TableCell className="text-right">
                <AppMenu
                  app={app}
                  action={action}
                  onTag={mayTag?.(app) ? onTag : undefined}
                />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableCard>
  )
}
/** Where it is reached, or what it is when nobody else can reach it. */
function AppAddress({ app }: { app: AppRow }) {
  const [first, ...others] = app.addresses
  if (!first)
    return app.type === 'database'
      ? `${app.kind}${app.version ? ` ${app.version}` : ''}`
      : `${app.kind}, private`
  return (
    <>
      {first.url ? (
        <a
          href={first.url}
          target="_blank"
          rel="noreferrer"
          className="hover:text-foreground hover:underline"
        >
          {first.label}
        </a>
      ) : (
        first.label
      )}
      {!!others.length && ` and ${others.length} more`}
    </>
  )
}
function AppMenu({
  app,
  action,
  onTag,
}: {
  app: AppRow
  action: ReturnType<typeof useAction>
  onTag?: (app: AppRow) => void
}) {
  const run = (name: 'start' | 'stop' | 'restart') =>
    void action.run(name, () => operateApp(app.project, app, name))
  const href = appHref(app)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={`Actions for ${app.name}`}
          disabled={!!action.busy}
        >
          <Ellipsis aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44 border-border">
        {app.can_deploy && (
          <DropdownMenuItem
            onSelect={() =>
              void action.run('deploy', () => deployApp(app.project, app.slug))
            }
          >
            Deploy
          </DropdownMenuItem>
        )}
        {['running', 'failed'].includes(app.state) && (
          <>
            <DropdownMenuItem onSelect={() => run('restart')}>
              Restart
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => run('stop')}>
              Stop
            </DropdownMenuItem>
          </>
        )}
        {app.state === 'stopped' && (
          <DropdownMenuItem onSelect={() => run('start')}>
            Start
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link to={href} search={{ tab: 'logs' }}>
            Logs
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link to={href} search={{ tab: 'settings' }}>
            Settings
          </Link>
        </DropdownMenuItem>
        {onTag && (
          <DropdownMenuItem onSelect={() => onTag(app)}>
            {app.tag ? 'Change the tag' : 'Add a tag'}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
