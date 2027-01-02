import { SearchSelect } from './components/ui/search-select'
import { Link } from '@tanstack/react-router'
import {
  Table,
  TableHeader,
  TableRow,
  TableHead,
  TableBody,
  TableCell,
} from '@/components/ui/table'
import { FieldGroup, Field, FieldLabel } from '@/components/ui/field'
import { Card, TableCard } from './components/ui/card'
import { CopyButton } from './components/copy-button'
import { SearchField } from './components/search-field'
import { StateMark, type State } from './components/state-mark'
import { InventoryCard } from './components/inventory-card'
import { useEffect, useRef, useState, type RefObject } from 'react'
import {
  Activity,
  Globe,
  Info,
  Pause,
  Play,
  RotateCw,
  ScrollText,
  Square,
  Trash2,
} from 'lucide-react'
import {
  pm2Actions,
  type Pm2Action,
  type Pm2Logs,
  type Pm2Result,
  type Pm2Worker,
} from '@kloud/protocol/pm2'
import {
  api,
  hasConnector,
  hasServer,
  resourceBase,
  organizationApiPath,
  type ResourceScope,
  type Connector,
  type Project,
  type User,
} from './api'
import { usePolling, ErrorMessage, bytes } from './components'
import { Nothing, Section } from './page'
import { percent } from './server-usage'
import { useAction } from './use-action'
import { Button, Checkbox } from './components/ui/controls'
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from './components/ui/dialog'
import QuickTip from './components/quickTip'

export interface Pm2App {
  id: string
  connector_id: string
  connector_name: string
  host: string | null
  name: string
  namespace: string
  project_slug: string | null
  workers: Pm2Worker[]
  present: boolean
  stale: boolean
  seen: string | null
}
type Permissions = {
  available: boolean
  view: boolean
  logs: boolean
  manage: boolean
  delete: boolean
}
const stale = (app: Pm2App) =>
  app.stale || !app.seen || Date.now() - Date.parse(app.seen) > 20000
const uptime = (workers: Pm2Worker[]) => {
  const times = workers
    .filter((w) => w.status === 'online' && w.uptime !== null)
    .map((w) => w.uptime!)
  if (!times.length) return '—'
  const seconds = Math.max(
    0,
    Math.floor((Date.now() - Math.min(...times)) / 1000),
  )
  return seconds < 60
    ? `${seconds}s`
    : seconds < 3600
      ? `${Math.floor(seconds / 60)}m`
      : `${Math.floor(seconds / 3600)}h`
}
const crashing = (app: Pm2App) =>
  app.present &&
  !stale(app) &&
  app.workers.some((w) => ['errored', 'waiting restart'].includes(w.status))
const workerStates: Record<
  Pm2Worker['status'],
  { state: State; label: string }
> = {
  online: { state: 'running', label: 'Online' },
  launching: { state: 'deploying', label: 'Starting' },
  'waiting restart': { state: 'failed', label: 'Keeps crashing' },
  errored: { state: 'failed', label: 'Keeps crashing' },
  stopping: { state: 'deploying', label: 'Stopping' },
  stopped: { state: 'stopped', label: 'Stopped' },
  'one-launch-status': { state: 'deploying', label: 'Starting' },
  unknown: { state: 'unreachable', label: 'Not known' },
}
const appState = (app: Pm2App): { state: State; label: string } => {
  if (!app.present || !app.workers.length)
    return { state: 'stopped', label: 'Not in PM2 now' }
  if (stale(app)) return { state: 'unreachable', label: 'Not reachable' }
  if (crashing(app)) return workerStates.errored
  const online = app.workers.filter((w) => w.status === 'online').length
  return online && online < app.workers.length
    ? {
        state: 'warning',
        label: `${online} of ${app.workers.length} online`,
      }
    : workerStates[app.workers[0]!.status]
}

export function Pm2Page({
  user,
  projects,
  project,
  connector,
}: {
  user: User
  projects: Project[]
  project?: string
  connector?: Connector
}) {
  const scope: ResourceScope = connector
    ? { kind: 'connector', connector: connector.id }
    : { kind: 'project', project: project! }
  const [revision, setRevision] = useState(0),
    [find, setFind] = useState('')
  const { data, error } = usePolling<Pm2App[]>(
    resourceBase(scope) + '/pm2',
    revision,
  )
  // In a project, only the window of an app knows what somebody may do.
  const operate =
    !!connector && hasConnector(user, 'connectors.operate', connector.id)
  const text = find.trim().toLowerCase()
  const shown = data?.filter((app) =>
    [app.name, app.namespace, app.project_slug ?? ''].some((value) =>
      value.toLowerCase().includes(text),
    ),
  )
  const broken = operate ? data?.find(crashing) : undefined
  return (
    <>
      {connector && (
        <Card className="flex-row gap-3">
          <Info
            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <div className="min-w-0">
            <p className="font-semibold">
              These run on the server itself, without Docker
            </p>
            <p className="text-[13px] text-muted-foreground">
              Kloud shows their logs, restarts them and gives them a domain.
              Deploying them stays with you.
            </p>
          </div>
        </Card>
      )}
      <ErrorMessage message={error} />
      {!data && !error && <p role="status">Loading the apps of PM2…</p>}
      {data?.length === 0 && (
        <Nothing title="No apps of PM2">
          <p className="max-w-[56ch] text-[13px] text-muted-foreground">
            {connector
              ? connector.discovery
                ? 'Nothing runs in PM2 on this server now.'
                : 'Apps without a project are hidden. Turn on containers that Kloud did not deploy in the settings of this server to see them.'
              : 'Somebody who manages the servers can give this project one.'}
          </p>
        </Nothing>
      )}
      {!!data?.length && (
        <Section
          title="Apps of PM2"
          action={
            data.length > 1 && (
              <SearchField
                label="Find an app"
                value={find}
                onChange={(event) => setFind(event.target.value)}
              />
            )
          }
        >
          {shown!.length ? (
            <TableCard>
              <Table aria-label="Apps of PM2">
                <TableHeader>
                  <TableRow>
                    {[
                      'App',
                      connector ? 'Project' : 'Server',
                      'Memory',
                      'Processor',
                      'Restarts',
                      'State',
                    ].map((label) => (
                      <TableHead key={label}>{label}</TableHead>
                    ))}
                    <TableHead>
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shown!.map((app) => (
                    <Pm2Row
                      key={app.id}
                      app={app}
                      scope={scope}
                      projects={projects}
                      publish={hasServer(user, 'connectors.manage')}
                      operate={operate}
                      refresh={() => setRevision((v) => v + 1)}
                    />
                  ))}
                </TableBody>
              </Table>
            </TableCard>
          ) : (
            <Nothing title="No app matches that" />
          )}
        </Section>
      )}
      {broken && <LastLines key={broken.id} app={broken} scope={scope} />}
    </>
  )
}

/** What an app wrote to its error log before it crashed. */
function LastLines({ app, scope }: { app: Pm2App; scope: ResourceScope }) {
  const [output, setOutput] = useState<string>(),
    [error, setError] = useState('')
  useEffect(() => {
    const source = new EventSource(
      organizationApiPath(
        `${resourceBase(scope)}/pm2/${app.id}/logs?stream=stderr`,
      ),
    )
    source.onmessage = (event) => {
      const data = JSON.parse(event.data) as Pm2Logs
      setOutput(data.output)
      setError(data.unavailable ? 'Its error log cannot be read.' : '')
    }
    const fail = () => {
      source.close()
      setError('Its error log cannot be read now.')
    }
    source.addEventListener('unavailable', fail)
    source.onerror = fail
    return () => source.close()
  }, [app.id])
  const lines = output?.trimEnd().split('\n').slice(-20).join('\n')
  return (
    <Section
      title={`Last lines of ${app.name}`}
      description="From its error log."
      action={
        lines && (
          <CopyButton text={lines} label="Copy the log" variant="secondary">
            Copy the log
          </CopyButton>
        )
      }
    >
      {error ? (
        <p role="status" className="text-[13px] text-muted-foreground">
          {error}
        </p>
      ) : (
        <pre
          tabIndex={0}
          aria-label={`Last lines of ${app.name}`}
          className="max-h-80 overflow-auto rounded-xl border border-border bg-rail p-4 font-mono text-[12.5px] leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap"
        >
          {lines ?? 'Loading…'}
          {lines === '' && 'It wrote nothing there.'}
        </pre>
      )}
    </Section>
  )
}

function Pm2Row({
  app,
  scope,
  projects,
  publish,
  operate,
  refresh,
}: {
  app: Pm2App
  scope: ResourceScope
  projects: Project[]
  /** Whether this person may open something on a server to the internet. */
  publish: boolean
  /** Whether they may restart it right from the list. */
  operate: boolean
  refresh: () => void
}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const { busy, error, run } = useAction(refresh)
  const current = app.present && !stale(app)
  const sum = (pick: (worker: Pm2Worker) => number | null) =>
    current && app.workers.some((w) => pick(w) !== null)
      ? app.workers.reduce((total, w) => total + (pick(w) ?? 0), 0)
      : null
  const cpu = sum((w) => w.cpu),
    restarts = sum((w) => w.restarts)
  const project = projects.find((item) => item.slug === app.project_slug)
  return (
    <TableRow>
      <TableCell className="min-w-[200px] whitespace-normal">
        <Button
          ref={trigger}
          variant="link"
          className="h-auto text-left font-semibold break-all whitespace-normal text-foreground"
          aria-label={`Open ${app.name}`}
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          {app.name}
        </Button>
        <div className="text-[12.5px] text-dim">
          {app.namespace}, {app.workers.length}{' '}
          {app.workers.length === 1 ? 'worker' : 'workers'}
          {current &&
            uptime(app.workers) !== '—' &&
            `, up for ${uptime(app.workers)}`}
        </div>
        <ErrorMessage message={error} />
      </TableCell>
      <TableCell>
        {scope.kind === 'project' ? (
          (app.host ?? app.connector_name)
        ) : project ? (
          <Link
            className="text-primary hover:text-link-hover"
            to="/projects/$projectSlug"
            params={{ projectSlug: project.slug }}
          >
            {project.name}
          </Link>
        ) : (
          <span className="text-dim">{app.project_slug ?? 'None'}</span>
        )}
      </TableCell>
      <TableCell>{bytes(sum((w) => w.memory))}</TableCell>
      <TableCell>{cpu === null ? '—' : percent(cpu)}</TableCell>
      <TableCell className={crashing(app) ? 'text-status-danger' : undefined}>
        {restarts === null
          ? '—'
          : restarts
            ? `${restarts} ${restarts === 1 ? 'time' : 'times'}`
            : 'None'}
      </TableCell>
      <TableCell>
        <StateMark {...appState(app)} />
      </TableCell>
      <TableCell>
        <div className="flex items-center justify-end gap-1">
          {operate && (
            <Button
              size="sm"
              disabled={!current || !!busy}
              aria-label={`Restart ${app.name}`}
              onClick={() =>
                void run('restart', async () => {
                  const { results } = await api<Pm2Result>(
                    `${resourceBase(scope)}/pm2/${app.id}/operation`,
                    'POST',
                    { action: 'restart' },
                  )
                  const failed = results.filter((item) => !item.ok)
                  if (failed.length)
                    throw new Error(
                      `Not every worker started again: ${failed.map((item) => `#${item.id}`).join(', ')}`,
                    )
                })
              }
            >
              {busy ? 'Restarting…' : 'Restart'}
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Log of ${app.name}`}
            title="Log"
            onClick={() => setOpen(true)}
          >
            <ScrollText aria-hidden="true" />
          </Button>
        </div>
        <Pm2Operations
          app={app}
          scope={scope}
          publish={publish}
          refresh={refresh}
          open={open}
          onOpenChange={setOpen}
          trigger={trigger}
        />
      </TableCell>
    </TableRow>
  )
}

function Pm2Operations({
  app,
  scope,
  publish,
  refresh,
  open,
  onOpenChange,
  trigger,
}: {
  app: Pm2App
  scope: ResourceScope
  publish: boolean
  refresh: () => void
  open: boolean
  onOpenChange: (open: boolean) => void
  trigger: RefObject<HTMLButtonElement | null>
}) {
  const [permissions, setPermissions] = useState<Permissions>(),
    [error, setError] = useState(''),
    [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false),
    [confirmAction, setConfirmAction] = useState<Pm2Action>()
  const submitting = useRef(false)
  const title = useRef<HTMLHeadingElement>(null)
  const current = app.present && !stale(app)
  const base = resourceBase(scope) + '/pm2/' + app.id
  useEffect(() => {
    if (!open) return
    setError('')
    setMessage('')
    setPermissions(undefined)
    let active = true
    const load = () =>
      api<Permissions>(`${base}/permissions`)
        .then((value) => {
          if (active) setPermissions(value)
        })
        .catch((e) => {
          if (active) {
            setPermissions(undefined)
            setError(e.message)
          }
        })
    void load()
    const timer = setInterval(() => void load(), 5000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [open, base])
  async function perform(action: Pm2Action) {
    if (submitting.current) return
    submitting.current = true
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await api<Pm2Result>(`${base}/operation`, 'POST', {
        action,
      })
      const failures = result.results.filter((r) => !r.ok)
      if (failures.length)
        setError(
          `${action}: ${result.results.length - failures.length} succeeded; workers ${failures.map((r) => r.id).join(', ')} failed or have an unknown outcome. Inspect host state before retrying.`,
        )
      else
        setMessage(`${action} completed for ${result.results.length} workers.`)
      refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'PM2 operation failed')
    } finally {
      submitting.current = false
      setBusy(false)
      setConfirmAction(undefined)
    }
  }
  const available = permissions?.available && app.present && !stale(app)
  const icons = {
    start: Play,
    stop: Square,
    restart: RotateCw,
    reload: Activity,
    delete: Trash2,
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) {
          onOpenChange(next)
          if (!next) setConfirmAction(undefined)
        }
      }}
    >
      <DialogContent
        className="!max-w-4xl flex flex-col gap-4"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          title.current?.focus()
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          trigger.current?.focus()
        }}
      >
        <DialogTitle
          ref={title}
          tabIndex={-1}
          className="text-lg font-semibold break-all outline-none"
        >
          {app.name}
        </DialogTitle>
        <DialogDescription>
          {app.namespace} · {app.host ?? app.connector_name}
        </DialogDescription>
        <section
          className="flex flex-col gap-2"
          aria-label={`${app.name} workers`}
        >
          <h3 className="text-sm font-medium">Workers</h3>
          {!app.workers.length && (
            <p className="text-sm text-muted-foreground">No current workers.</p>
          )}
          {app.workers.map((worker) => (
            <p key={worker.id} className="text-sm">
              #{worker.id} · PID {worker.pid} · {worker.mode}
              {current && (
                <>
                  {' '}
                  · <StateMark {...workerStates[worker.status]} />
                </>
              )}{' '}
              · CPU {current && worker.cpu !== null ? `${worker.cpu}%` : '—'} ·
              RAM {current ? bytes(worker.memory) : '—'} · uptime{' '}
              {current ? uptime([worker]) : '—'} · {worker.restarts} restarts
            </p>
          ))}
        </section>
        <ErrorMessage message={error} />
        {message && <p role="status">{message}</p>}
        {!permissions && !error && <p role="status">Loading permissions…</p>}
        {permissions && !available && (
          <p className="text-muted-foreground">
            {scope.kind === 'connector' && !permissions.manage
              ? 'Operate connector resources permission required. Actions and logs are disabled.'
              : 'PM2 host or application unavailable. Actions and logs are disabled.'}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {publish && (
            <Button asChild variant="primary">
              <Link
                to="/public-access"
                search={{
                  kind: 'proxy',
                  server: app.connector_id,
                  name: app.name,
                }}
              >
                <Globe aria-hidden="true" />
                Give it a domain
              </Link>
            </Button>
          )}
          {pm2Actions.map((action) => {
            const allowed =
              permissions?.[action === 'delete' ? 'delete' : 'manage']
            const Icon = icons[action]
            return (
              <QuickTip
                key={action}
                portal
                content={
                  !allowed
                    ? scope.kind === 'connector'
                      ? 'Operate connector resources permission required'
                      : `PM2 ${action === 'delete' ? 'Delete' : 'Manage'} permission required`
                    : `${action} all workers in this application`
                }
              >
                <Button
                  disabled={!available || !allowed || busy}
                  variant={action === 'delete' ? 'destructive' : 'default'}
                  onClick={() =>
                    action === 'stop' || action === 'delete'
                      ? setConfirmAction(action)
                      : void perform(action)
                  }
                >
                  <Icon data-icon="inline-start" aria-hidden="true" />
                  {action}
                </Button>
              </QuickTip>
            )
          })}
        </div>
        {confirmAction && (
          <div
            className="rounded border border-border bg-background p-4 flex flex-col gap-3"
            role="alert"
          >
            <p>
              {confirmAction} {app.name} ({app.namespace}) and all{' '}
              {app.workers.length} workers?
            </p>
            {confirmAction === 'delete' && (
              <p className="text-sm text-muted-foreground">
                This removes the application from PM2. Register it again on the
                server to start it afterward. The saved boot list is unchanged.
              </p>
            )}
            <div className="flex gap-2">
              <Button
                disabled={busy}
                variant="destructive"
                onClick={() => void perform(confirmAction)}
              >
                Confirm {confirmAction}
              </Button>
              <Button
                disabled={busy}
                onClick={() => setConfirmAction(undefined)}
              >
                Cancel
              </Button>
            </div>
          </div>
        )}
        {permissions?.logs ? (
          <Pm2LogViewer
            base={base}
            app={app}
            available={!!available && !busy}
          />
        ) : (
          permissions && (
            <p className="text-muted-foreground">
              {scope.kind === 'connector'
                ? 'Operate connector resources permission required to read output.'
                : 'PM2 Logs permission required to read output.'}
            </p>
          )
        )}
        <div className="flex justify-end">
          <Button disabled={busy} onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function Pm2LogViewer({
  base,
  app,
  available,
}: {
  base: string
  app: Pm2App
  available: boolean
}) {
  const [channel, setChannel] = useState('combined'),
    [worker, setWorker] = useState(''),
    [paused, setPaused] = useState(false),
    [autoScroll, setAutoScroll] = useState(true)
  const [output, setOutput] = useState(''),
    [error, setError] = useState(''),
    [received, setReceived] = useState(false),
    [retry, setRetry] = useState(0)
  const log = useRef<HTMLPreElement>(null)
  useEffect(() => {
    setOutput('')
    setError('')
    setReceived(false)
  }, [base, channel, worker])
  useEffect(() => {
    if (!available || paused) return
    setError('')
    const query = new URLSearchParams({
      stream: channel,
      ...(worker ? { worker } : {}),
    })
    const source = new EventSource(organizationApiPath(`${base}/logs?${query}`))
    source.onmessage = (event) => {
      const data = JSON.parse(event.data) as Pm2Logs
      setOutput(data.output)
      setReceived(true)
      setError(
        data.unavailable
          ? channel === 'combined'
            ? 'Live logs are unavailable. Check the PM2 event socket (pub.sock) and reconnect.'
            : 'Some log files are unavailable. Check log mounts and permissions on the connector.'
          : '',
      )
    }
    const fail = () => {
      setError('Log access ended or PM2 host unavailable.')
      source.close()
    }
    source.addEventListener('unavailable', fail)
    source.onerror = fail
    return () => source.close()
  }, [base, channel, worker, available, paused, retry])
  useEffect(() => {
    if (autoScroll && log.current)
      log.current.scrollTop = log.current.scrollHeight
  }, [output, autoScroll])
  return (
    <section aria-label="PM2 logs" className="flex flex-col gap-3">
      <FieldGroup className="flex flex-wrap items-end gap-3 flex-row">
        <Field>
          <FieldLabel>Stream</FieldLabel>
          <SearchSelect
            aria-label="Log stream"
            value={channel}
            onChange={(e) => setChannel(e.target.value)}
          >
            <option value="combined">Combined live</option>
            <option value="stdout">stdout file</option>
            <option value="stderr">stderr file</option>
          </SearchSelect>
        </Field>
        <Field>
          <FieldLabel>Worker</FieldLabel>
          <SearchSelect
            aria-label="Log worker"
            value={worker}
            onChange={(e) => setWorker(e.target.value)}
          >
            <option value="">All workers</option>
            {app.workers.map((w) => (
              <option key={w.id} value={w.id}>
                #{w.id}
              </option>
            ))}
          </SearchSelect>
        </Field>
        <Button onClick={() => setPaused((v) => !v)}>
          {paused ? (
            <Play data-icon="inline-start" />
          ) : (
            <Pause data-icon="inline-start" />
          )}
          {paused ? 'Resume' : 'Pause'}
        </Button>
        <Field orientation="horizontal" className="items-center gap-2">
          <Checkbox
            checked={autoScroll}
            onCheckedChange={(v) => setAutoScroll(v === true)}
          />
          <FieldLabel>Auto-scroll</FieldLabel>
        </Field>
        {error && (
          <Button
            disabled={!available || paused}
            onClick={() => setRetry((v) => v + 1)}
          >
            Reconnect logs
          </Button>
        )}
      </FieldGroup>
      <ErrorMessage message={error} />
      <p className="text-xs text-muted-foreground">
        {paused
          ? 'Paused'
          : !available
            ? 'Unavailable'
            : channel === 'combined'
              ? 'Live stdout + stderr · PM2 arrival order · updates every 1.5s'
              : 'Recent file output · refreshes every 1.5s'}{' '}
        · up to 200 lines / 48 KB
      </p>
      {channel === 'combined' && (
        <p className="text-xs text-muted-foreground">
          Captured while the connector is connected. Use a file view for older
          output.
        </p>
      )}
      <pre
        ref={log}
        aria-label="Log output"
        tabIndex={0}
        className="h-80 overflow-auto rounded border border-border bg-background p-4 text-xs text-foreground whitespace-pre-wrap break-all"
      >
        {output ||
          (received
            ? channel === 'combined'
              ? 'Waiting for new PM2 output…'
              : 'No recent output.'
            : 'Waiting for logs…')}
      </pre>
    </section>
  )
}

export function Pm2Inventory({ projects }: { projects: Project[] }) {
  const choices = usePolling<Project[]>('/admin/containers/projects')
  const [revision, setRevision] = useState(0),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false)
  const { data, error: loadError } = usePolling<Pm2App[]>(
    '/admin/pm2',
    revision,
  )
  async function assign(app: string, project: string) {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await api(`/admin/pm2/${app}`, 'PUT', { project: project || null })
      setMessage('PM2 assignment saved.')
      setRevision((v) => v + 1)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Assignment failed')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="mt-6 flex flex-col gap-4" aria-label="PM2 inventory">
      <h2>PM2 inventory</h2>
      <p className="text-sm text-muted-foreground">
        Enable PM2 and discovery on a connector to assign applications.
        Assignments follow the same host, namespace, and name across recreation.
      </p>
      <ErrorMessage message={error || loadError || choices.error} />
      {message && <p role="status">{message}</p>}
      {!data && !loadError && <p>Loading PM2 inventory…</p>}
      {data?.length === 0 && (
        <p className="text-muted-foreground">No PM2 applications discovered.</p>
      )}
      {data?.map((app) => (
        <InventoryCard
          key={`${app.id}:${app.project_slug}:${revision}`}
          name={app.name}
          icon={Activity}
          metadata={`${app.namespace} · ${app.host ?? app.connector_name}`}
          status={<StateMark {...appState(app)} />}
          onSubmit={(e) => {
            e.preventDefault()
            void assign(
              app.id,
              String(new FormData(e.currentTarget).get('project') ?? ''),
            )
          }}
        >
          <Field data-disabled={busy}>
            <FieldLabel>Project</FieldLabel>
            <SearchSelect
              name="project"
              aria-label={`Project for ${app.name} (${app.namespace})`}
              defaultValue={app.project_slug ?? ''}
              disabled={busy}
            >
              <option value="">Unassigned</option>
              {(choices.data ?? projects).map((p) => (
                <option key={p.slug} value={p.slug}>
                  {p.name}
                </option>
              ))}
            </SearchSelect>
          </Field>
          <div className="inventory-card-actions">
            <Button type="submit" disabled={busy}>
              Save assignment
            </Button>
          </div>
        </InventoryCard>
      ))}
    </section>
  )
}
