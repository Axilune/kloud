import { Link } from '@tanstack/react-router'
import { Ellipsis, Plus } from 'lucide-react'
import { useState } from 'react'
import { ErrorMessage } from '../components'
import { MemoryTrend } from '../components/sparkline'
import { StateMark } from '../components/state-mark'
import { TableCard } from '../components/ui/card'
import { Button, Input } from '../components/ui/controls'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table'
import { activeTab, Filters, Nothing, Page, Section } from '../page'
import { useAction } from '../use-action'
import {
  appHref,
  deployApp,
  operateApp,
  useWorkspace,
  type AppRow,
} from '../workspace'
import { NewButton } from './home'
import { ProjectMenu } from './delete-project'
import { NewProjectButton } from './project-dialog'

const tabs = [
  { id: 'all', label: 'All' },
  { id: 'projects', label: 'Projects' },
  { id: 'standalone', label: 'Standalone' },
  { id: 'databases', label: 'Databases' },
]
export function AppsPage({ tab: wanted }: { tab?: string }) {
  const { apps, projects, list, error, refresh } = useWorkspace()
  const [filter, setFilter] = useState('')
  const action = useAction(refresh)
  const tab = activeTab(tabs, wanted)
  const standalone = new Set(
    projects.filter((item) => item.standalone).map((item) => item.slug),
  )
  const text = filter.trim().toLowerCase()
  const shown = apps.filter(
    (app) =>
      (tab === 'all' ||
        (tab === 'databases'
          ? app.type === 'database'
          : standalone.has(app.project) === (tab === 'standalone'))) &&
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
    // An empty project shows up where someone looks for projects.
    .filter(
      (group) =>
        group.apps.length || (!text && ['all', 'projects'].includes(tab)),
    )
  const single = shown.filter((app) => standalone.has(app.project))
  return (
    <Page
      title="Apps"
      actions={
        <>
          <NewProjectButton />
          <NewButton />
        </>
      }
      tabs={tabs}
      tab={tab}
      error={error}
    >
      <ErrorMessage message={action.error} />
      {!!apps.length && (
        <Filters>
          <Input
            type="search"
            aria-label="Filter apps"
            placeholder="Filter by name, address or server"
            className="max-sm:col-span-2 sm:max-w-[340px]"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          <span role="status" className="text-[13px] text-dim">
            {shown.length} of {apps.length}
          </span>
        </Filters>
      )}
      {list && !apps.length && !groups.length && (
        <Nothing title="No apps yet">
          <NewButton />
        </Nothing>
      )}
      {!!apps.length && !shown.length && !groups.length && (
        <Nothing
          title={text ? 'No app matches that' : 'Nothing of this kind yet'}
        >
          {text ? (
            <Button onClick={() => setFilter('')}>Clear the filter</Button>
          ) : (
            <NewButton />
          )}
        </Nothing>
      )}
      {groups.map(({ project, apps: rows }) => (
        <Section
          key={project.slug}
          title={project.name}
          action={
            <div className="flex flex-wrap gap-1">
              {project.can_create && (
                <Button asChild variant="ghost">
                  <Link to="/apps/new" search={{ project: project.slug }}>
                    <Plus aria-hidden="true" />
                    Add to project
                  </Link>
                </Button>
              )}
              <Button asChild variant="ghost">
                <Link
                  to="/projects/$projectSlug"
                  params={{ projectSlug: project.slug }}
                >
                  Open project
                </Link>
              </Button>
              <ProjectMenu project={project} />
            </div>
          }
        >
          {rows.length ? (
            <AppTable apps={rows} action={action} />
          ) : (
            <p className="text-[13px] text-dim">Nothing in this project yet.</p>
          )}
        </Section>
      ))}
      {!!single.length && (
        <Section title={groups.length ? 'Standalone' : undefined}>
          <AppTable apps={single} action={action} />
        </Section>
      )}
    </Page>
  )
}

export function AppTable({
  apps,
  action,
}: {
  apps: AppRow[]
  action: ReturnType<typeof useAction>
}) {
  return (
    <TableCard>
      <Table className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead className="desk:w-[28%]">App</TableHead>
            <TableHead className="w-28 desk:w-[14%]">State</TableHead>
            <TableHead className="max-desk:hidden">Address</TableHead>
            <TableHead className="w-[13%] max-desk:hidden">Server</TableHead>
            <TableHead className="w-[190px] max-desk:hidden">
              Memory, last hour
            </TableHead>
            <TableHead className="w-14">
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {apps.map((app) => (
            <TableRow key={`${app.type}/${app.project}/${app.slug}`}>
              <TableCell>
                <Link
                  to={appHref(app)}
                  className="block min-w-0 truncate font-semibold hover:underline"
                  title={app.name}
                >
                  {app.name}
                </Link>
                <span className="text-[13px] text-dim">{app.kind}</span>
              </TableCell>
              <TableCell>
                <StateMark state={app.state} />
              </TableCell>
              <TableCell className="max-desk:hidden">
                <AppAddress app={app} />
              </TableCell>
              <TableCell className="break-words text-muted-foreground max-desk:hidden">
                {app.servers.join(', ')}
              </TableCell>
              <TableCell className="max-desk:hidden">
                {app.state !== 'new' && <MemoryTrend app={app} />}
              </TableCell>
              <TableCell className="text-right">
                <AppMenu app={app} action={action} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableCard>
  )
}
export function AppAddress({ app }: { app: AppRow }) {
  const [first, ...others] = app.addresses
  if (!first) return <span className="text-dim">Private</span>
  return (
    <span className="break-words">
      {first.url ? (
        <a
          href={first.url}
          target="_blank"
          rel="noreferrer"
          className="text-primary hover:underline"
        >
          {first.label}
        </a>
      ) : (
        first.label
      )}
      {!!others.length && (
        <span className="text-dim"> and {others.length} more</span>
      )}
    </span>
  )
}
function AppMenu({
  app,
  action,
}: {
  app: AppRow
  action: ReturnType<typeof useAction>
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
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
