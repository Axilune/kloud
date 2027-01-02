import { Link } from '@tanstack/react-router'
import { Box, ScrollText, Terminal } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import type { Container } from '@kloud/protocol'
import {
  hasConnector,
  hasServer,
  resourceBase,
  type Connector,
  type ContainerRow,
  type Project,
  type ResourceScope,
  type User,
} from './api'
import { bytes, ErrorMessage, usePolling } from './components'
import { ContainerAssignment } from './components/container-assignment'
import { Meter } from './components/meter'
import { SearchField } from './components/search-field'
import { StateMark, type State } from './components/state-mark'
import { TableCard } from './components/ui/card'
import { Button } from './components/ui/controls'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './components/ui/table'
import { ToggleGroup, ToggleGroupItem } from './components/ui/toggle-group'
import { ContainerOperations } from './container-operations'
import { Filters, Nothing, Row, RowList, Section } from './page'
import { percent } from './server-usage'
import { storageEngine } from './storage-images'
import { appHref, useWorkspace } from './workspace'

type Ports = Container['ports']
const engineOf = (row: ContainerRow) => storageEngine(row.data.image)?.name

function containerState(
  row: ContainerRow,
  stale: boolean,
): { state: State; label: string } {
  if (stale) return { state: 'unreachable', label: 'Not reachable' }
  switch (row.data.state) {
    case 'running':
      return row.data.health === 'unhealthy'
        ? { state: 'failed', label: 'Not healthy' }
        : row.data.health === 'starting'
          ? { state: 'deploying', label: 'Starting' }
          : { state: 'running', label: 'Running' }
    case 'restarting':
      return { state: 'deploying', label: 'Restarting' }
    case 'paused':
      return { state: 'stopped', label: 'Paused' }
    case 'created':
      return { state: 'new', label: 'Not started' }
    case 'dead':
      return { state: 'failed', label: 'Failed' }
    default:
      return { state: 'stopped', label: 'Stopped' }
  }
}

function useContainers(scope: ResourceScope) {
  const [turn, setTurn] = useState(0)
  const { data, error, now } = usePolling<ContainerRow[]>(
    resourceBase(scope) + '/containers',
    turn,
  )
  return {
    data,
    error,
    refresh: () => setTurn((n) => n + 1),
    isStale: (row: ContainerRow) =>
      row.stale || !row.seen || now - Date.parse(row.seen) > 20000,
  }
}

/** The name opens everything about a container, the buttons one part of it. */
function useOperations(row: ContainerRow, scope: ResourceScope) {
  const [open, setOpen] = useState(false),
    [start, setStart] = useState<'logs' | 'terminal'>('logs')
  const trigger = useRef<HTMLButtonElement>(null)
  const show = (what: typeof start) => {
    setStart(what)
    setOpen(true)
  }
  return {
    name: (
      <Button
        ref={trigger}
        variant="link"
        className="h-auto justify-start text-left font-semibold break-all whitespace-normal text-foreground"
        aria-label={`Manage ${row.data.name}`}
        aria-haspopup="dialog"
        onClick={() => show('logs')}
      >
        {row.data.name}
      </Button>
    ),
    buttons: (
      <>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Terminal of ${row.data.name}`}
          title="Terminal"
          disabled={row.data.state !== 'running'}
          onClick={() => show('terminal')}
        >
          <Terminal aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Log of ${row.data.name}`}
          title="Log"
          onClick={() => show('logs')}
        >
          <ScrollText aria-hidden="true" />
        </Button>
      </>
    ),
    dialog: (
      <ContainerOperations
        scope={scope}
        container={row}
        open={open}
        onOpenChange={setOpen}
        trigger={trigger}
        start={start}
      />
    ),
  }
}

function ContainerTable({
  label,
  rows,
  scope,
  isStale,
  heading,
  place,
}: {
  label: string
  rows: ContainerRow[]
  scope: ResourceScope
  isStale: (row: ContainerRow) => boolean
  /** Of the column with where it belongs or runs. */
  heading: string
  place: (row: ContainerRow) => ReactNode
}) {
  return (
    <TableCard>
      <Table aria-label={label}>
        <TableHeader>
          <TableRow>
            {['Container', heading, 'Memory', 'Processor', 'State'].map(
              (title) => (
                <TableHead key={title}>{title}</TableHead>
              ),
            )}
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <ContainerTableRow
              key={`${row.connector_id}:${row.container_id}`}
              row={row}
              scope={scope}
              stale={isStale(row)}
              place={place(row)}
            />
          ))}
        </TableBody>
      </Table>
    </TableCard>
  )
}
function ContainerTableRow({
  row,
  scope,
  stale,
  place,
}: {
  row: ContainerRow
  scope: ResourceScope
  stale: boolean
  place: ReactNode
}) {
  const { name, buttons, dialog } = useOperations(row, scope)
  const { memory, memoryLimit, cpu } = row.data
  const used =
    stale || memory === null
      ? '—'
      : `${bytes(memory)}${memoryLimit ? ` of ${bytes(memoryLimit)}` : ''}`
  return (
    <TableRow>
      <TableCell className="min-w-[220px] whitespace-normal">
        {name}
        {row.data.image && (
          <div className="mt-0.5 font-mono text-[12px] break-all text-dim">
            {row.data.image}
          </div>
        )}
      </TableCell>
      <TableCell className="min-w-[120px] whitespace-normal">{place}</TableCell>
      <TableCell>
        {used}
        {!stale && memory !== null && !!memoryLimit && (
          <Meter
            className="mt-1.5"
            label={`Memory of ${row.data.name}`}
            text={used}
            value={memory}
            limit={memoryLimit}
          />
        )}
      </TableCell>
      <TableCell>{stale || cpu === null ? '—' : percent(cpu)}</TableCell>
      <TableCell>
        <StateMark {...containerState(row, stale)} />
      </TableCell>
      <TableCell>
        <div className="flex justify-end gap-1">{buttons}</div>
        {dialog}
      </TableCell>
    </TableRow>
  )
}

/** The containers of a project. */
export function Compute({
  project,
}: {
  user: User
  projects: Project[]
  project: string
}) {
  const scope: ResourceScope = { kind: 'project', project }
  const { data, error, isStale } = useContainers(scope)
  return (
    <section className="flex min-w-0 flex-col gap-4">
      <ErrorMessage message={error} />
      {!data && !error && <p role="status">Loading containers…</p>}
      {data?.length === 0 && (
        <Nothing title="No containers yet">
          <p className="max-w-[56ch] text-[13px] text-muted-foreground">
            They appear here once an app of this project is deployed, or when
            somebody gives this project a container on the page of a server.
          </p>
        </Nothing>
      )}
      {!!data?.length && (
        <ContainerTable
          label="Containers"
          rows={data}
          scope={scope}
          isStale={isStale}
          heading="App"
          place={(row) => (
            <>
              {row.application && (
                <Link
                  to="/projects/$projectSlug/applications/$appSlug"
                  params={{ projectSlug: project, appSlug: row.application }}
                  className="text-primary hover:text-link-hover"
                >
                  {row.application}
                </Link>
              )}
              <div className="text-[12.5px] text-dim">
                {row.connector_name}
                {row.host && row.host !== row.connector_name && `, ${row.host}`}
              </div>
            </>
          )}
        />
      )}
    </section>
  )
}

const shownNames = {
  all: 'All',
  apps: 'Of apps',
  outside: 'Not in Kloud',
  stopped: 'Stopped',
}
/** The dashboard, its database and the connector, which are no apps. */
const partOfKloud = (row: ContainerRow) =>
  !row.project &&
  (/^kloud-(postgres|api|website|updater|migrate|restore|connector)-\d+$/.test(
    row.data.name,
  ) ||
    /(^|\/)kloud-(api|website|connector|build-helper)[:@]/.test(
      `${row.data.image}:`,
    ))

/** Everything that Docker runs on one server. */
export function ServerContainers({
  user,
  projects,
  server,
}: {
  user: User
  projects: Project[]
  server: Connector
}) {
  const scope: ResourceScope = { kind: 'connector', connector: server.id }
  const { data, error, isStale, refresh } = useContainers(scope)
  const { list } = useWorkspace()
  const [find, setFind] = useState(''),
    [shown, setShown] = useState<keyof typeof shownNames>('all')
  const assignable = server.discovery && hasServer(user, 'inventory.manage')
  const text = find.trim().toLowerCase()
  const rows = data?.filter(
    (row) =>
      (shown === 'all' ||
        (shown === 'apps'
          ? !!row.project
          : shown === 'outside'
            ? !row.project
            : !['running', 'restarting'].includes(row.data.state))) &&
      [
        row.data.name,
        row.data.image ?? '',
        row.project ?? '',
        row.application ?? '',
      ].some((value) => value.toLowerCase().includes(text)),
  )
  const ours = rows?.filter((row) => row.project) ?? []
  const kloud = rows?.filter(partOfKloud) ?? []
  const outside = rows?.filter((row) => !row.project && !partOfKloud(row)) ?? []
  const place = (row: ContainerRow) => {
    const app = list?.apps.find(
      (item) =>
        item.project === row.project &&
        (item.slug === row.application ||
          (!!item.id && row.data.name.endsWith(item.id))),
    )
    const project = projects.find((item) => item.slug === row.project)
    return (
      <>
        {app ? (
          <Link
            to={appHref(app)}
            className="text-primary hover:text-link-hover"
          >
            {app.name}
          </Link>
        ) : (
          (row.application ?? row.project)
        )}
        {project ? (
          <Link
            to="/projects/$projectSlug"
            params={{ projectSlug: project.slug }}
            className="block text-[12.5px] text-dim hover:underline"
          >
            {project.name}
          </Link>
        ) : (
          <div className="text-[12.5px] text-dim">{row.project}</div>
        )}
        {assignable && row.assignment === 'manual' && (
          <div className="mt-2">
            <ContainerAssignment container={row} onSaved={refresh} />
          </div>
        )}
      </>
    )
  }
  return (
    <>
      <ErrorMessage message={error} />
      {!data && !error && <p role="status">Loading containers…</p>}
      {!!data?.length && (
        <Filters>
          <SearchField
            label="Find a container or image"
            className="max-sm:col-span-2"
            value={find}
            onChange={(event) => setFind(event.target.value)}
          />
          <ToggleGroup
            type="single"
            aria-label="Which containers"
            className="max-sm:col-span-2"
            value={shown}
            onValueChange={(value) => value && setShown(value as typeof shown)}
          >
            {Object.entries(shownNames).map(([id, label]) => (
              <ToggleGroupItem key={id} value={id}>
                {label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </Filters>
      )}
      {data && !rows?.length && (
        <Nothing
          title={data.length ? 'No container matches that' : 'No containers'}
        >
          {!data.length && !server.discovery && (
            <p className="max-w-[56ch] text-[13px] text-muted-foreground">
              Only containers of your apps are shown.
            </p>
          )}
        </Nothing>
      )}
      {!!outside.length && (
        <Section
          title="Not in Kloud yet"
          description={`These run here without Kloud.${assignable ? ' Give one to a project, and the people of that project get its log and access to it.' : ''}`}
        >
          <RowList>
            {outside.map((row) => (
              <OutsideRow
                key={row.container_id}
                row={row}
                scope={scope}
                stale={isStale(row)}
              >
                {assignable && (
                  <ContainerAssignment container={row} onSaved={refresh} />
                )}
              </OutsideRow>
            ))}
          </RowList>
        </Section>
      )}
      {!!ours.length && (
        <Section title="Of your apps">
          <ContainerTable
            label="Of your apps"
            rows={ours}
            scope={scope}
            isStale={isStale}
            heading="App"
            place={place}
          />
        </Section>
      )}
      {!!kloud.length && (
        <Section title="Kloud itself">
          <ContainerTable
            label="Kloud itself"
            rows={kloud}
            scope={scope}
            isStale={isStale}
            heading="App"
            place={() => 'Kloud'}
          />
        </Section>
      )}
      {data && !server.discovery && shown !== 'apps' && (
        <p className="text-[13px] text-muted-foreground">
          Containers that Kloud did not deploy are hidden.{' '}
          {hasConnector(user, 'connectors.manage', server.id) && (
            <Link
              to="."
              search={{ tab: 'settings' } as never}
              className="text-primary hover:text-link-hover"
            >
              Show them in the settings
            </Link>
          )}
        </p>
      )}
    </>
  )
}
function OutsideRow({
  row,
  scope,
  stale,
  children,
}: {
  row: ContainerRow
  scope: ResourceScope
  stale: boolean
  children: ReactNode
}) {
  const { name, buttons, dialog } = useOperations(row, scope)
  const ports = [
    ...new Set(
      ((row.data as { ports?: Ports }).ports ?? []).flatMap((item) =>
        item.published ? [item.published] : [],
      ),
    ),
  ]
  const engine = engineOf(row)
  return (
    <Row
      icon={<Box className="size-4 self-center text-dim" aria-hidden="true" />}
      title={name}
      detail={
        <>
          {[
            engine,
            ports.length &&
              `open on ${ports.length > 1 ? 'ports' : 'port'} ${ports.join(', ')}`,
            !stale && row.data.memory !== null && bytes(row.data.memory),
          ]
            .filter(Boolean)
            .join(', ')}
          {row.data.image && (
            <span className="block font-mono text-[12px] break-all text-dim">
              {row.data.image}
            </span>
          )}
        </>
      }
    >
      <StateMark {...containerState(row, stale)} className="mr-2" />
      {buttons}
      {children}
      {dialog}
    </Row>
  )
}
