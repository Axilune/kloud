import { AppSwitcher, ProjectArrows } from '../app-switcher'
import { Link } from '@tanstack/react-router'
import {
  Database as DatabaseIcon,
  Ellipsis,
  Eye,
  EyeOff,
  Play,
  RotateCw,
  Square,
} from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { api, canBrowseConnectors, organizationApiPath } from '../api'
import { bytes, ErrorMessage, useLive } from '../components'
import { CopyButton } from '../components/copy-button'
import { LogStream } from '../components/log-stream'
import { runState, StateMark } from '../components/state-mark'
import { Card } from '../components/ui/card'
import { CollapsibleSection } from '../components/ui/collapsible'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { Button, Input } from '../components/ui/controls'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu'
import { Field, FieldDescription, FieldLabel } from '../components/ui/field'
import { Form } from '../components/ui/form'
import { ToggleGroup, ToggleGroupItem } from '../components/ui/toggle-group'
import { SettingRow } from '../components/setting-row'
import { readLog, type LogLine } from '../log-lines'
import {
  BackupDays,
  BackupDialog,
  DatabaseBackups,
  lastBackup,
  type Detail,
  type Host,
  type List,
} from './database-backups'
import { databaseEngines } from '@kloud/protocol/databases'
import {
  activeTab,
  Columns,
  Facts,
  Nothing,
  Page,
  Row,
  RowList,
  Section,
} from '../page'
import { useAction } from '../use-action'
import { ago, operateApp, useWorkspace } from '../workspace'
import {
  codeExamples,
  connectionString,
  type Credentials,
} from './database-connect'
import { ClickhouseSettings } from './clickhouse-settings'
import { EndedContainers } from './ended-containers'
import { MemoryUse, VolumeUse } from './usage'
import { MoveApp } from './move-app'
import { MoveServer } from './move-server'

const jobNames: Record<string, string> = {
  create: 'Create',
  start: 'Start',
  stop: 'Stop',
  restart: 'Restart',
  logs: 'Read the log',
  backup: 'Backup',
  restore: 'Restore',
  import: 'Import',
  replace: 'Restore',
  export: 'Download',
  'delete-archive': 'Delete a backup',
  'test-destination': 'Test a place for backups',
  reconcile: 'Check the server',
  configure: 'Change settings',
  update: 'Update',
  'clear-logs': 'Clear its own logs',
}
export function DatabasePage({
  project,
  id,
  tab: wanted,
}: {
  project: string
  id: string
  tab?: string
}) {
  const base = `/projects/${project}/databases`
  const path = `${base}/${id}`
  const { apps, list: workspace, user, refresh: refreshApps } = useWorkspace()
  const [turn, setTurn] = useState(0),
    [saving, setSaving] = useState(false)
  const refresh = () => {
    setTurn((n) => n + 1)
    refreshApps()
  }
  const { data: list, error } = useLive<List>(base, turn)
  const { data: detail } = useLive<Detail>(path, turn)
  const { data: hosts } = useLive<Host[]>(`${base}/hosts/list`)
  const action = useAction(refresh)
  const { confirm, confirmationDialog } = useConfirmation()
  const resource = list?.resources.find((item) => item.id === id)
  const app = apps.find((item) => item.type === 'database' && item.id === id)
  const home = workspace?.projects.find((item) => item.slug === project)
  const may = resource?.permissions ?? {}
  const tabs = [
    { id: 'overview', label: 'Overview' },
    ...(may.reveal ? [{ id: 'connect', label: 'Connect' }] : []),
    { id: 'backups', label: 'Backups' },
    { id: 'logs', label: 'Logs' },
    ...(may.manage || (resource && home?.can_manage)
      ? [{ id: 'settings', label: 'Settings' }]
      : []),
  ]
  const tab = activeTab(tabs, wanted)
  const last = lastBackup(detail)
  const newest = app?.update
  const engine = resource && databaseEngines[resource.engine]
  const kind = engine?.label
  const server =
    hosts?.find((item) => item.id === resource?.connector_id)?.name ??
    app?.servers.join(', ')
  const next = detail?.policies.find((item) => item.enabled)
  const updating = !!detail?.jobs.some(
    (job) => job.kind === 'update' && ['queued', 'running'].includes(job.state),
  )
  const post = (name: string, to: string, body: object = {}) =>
    void action.run(name, () =>
      api(`${path}${to}`, 'POST', {
        ...body,
        request_key: crypto.randomUUID(),
      }),
    )
  const operate = (name: 'start' | 'stop' | 'restart') =>
    void action.run(name, () => operateApp(project, app!, name))
  const updateHint = `It fixes security problems, keeps the data and restarts the database, usually within a minute. If it does not start, Kloud goes back to ${resource?.version}.`
  const updateButton = may.manage && resource && newest && (
    <Button
      size="sm"
      className="self-start"
      disabled={!!action.busy || updating}
      onClick={async () => {
        if (
          await confirm({
            title: `Update ${resource.name} to ${newest}?`,
            description: `Apps lose their connection for a moment. ${last ? `Last backup: ${last.text}.` : 'This database has no backup yet. Make one first if the data matters.'}`,
            actionLabel: 'Update now',
          })
        )
          post('update', '/update')
      }}
    >
      {updating ? 'Updating…' : `Update to ${newest}`}
    </Button>
  )
  return (
    <Page
      title={resource?.name ?? app?.name ?? 'Database'}
      crumbs={[
        { label: 'Apps', to: '/apps' },
        ...(home && !home.standalone
          ? [
              {
                label: home.name,
                to: `/projects/${project}`,
                beside: <ProjectArrows project={project} tab={wanted} />,
              },
            ]
          : []),
      ]}
      switcher={
        <AppSwitcher
          app={app}
          title={resource?.name ?? app?.name ?? 'Database'}
          tab={wanted}
        />
      }
      status={app && <StateMark state={app.state} />}
      lead={
        resource && (
          <>
            {kind} {resource.version}
            {server && (
              <>
                {' on '}
                {canBrowseConnectors(user) ? (
                  <Link
                    to="/servers/$serverId"
                    params={{ serverId: resource.connector_id }}
                  >
                    {server}
                  </Link>
                ) : (
                  server
                )}
              </>
            )}
            .{' '}
            {detail && (last ? `Last backup ${last.text}.` : 'No backup yet.')}
          </>
        )
      }
      actions={
        resource &&
        app && (
          <>
            {may.manage &&
              (app.state === 'stopped' ? (
                <Button
                  disabled={!!action.busy}
                  onClick={() => operate('start')}
                >
                  <Play aria-hidden="true" />
                  Start
                </Button>
              ) : (
                <Button
                  disabled={!!action.busy}
                  onClick={() => operate('restart')}
                >
                  <RotateCw aria-hidden="true" />
                  Restart
                </Button>
              ))}
            {may.backup && (
              <Button variant="primary" onClick={() => setSaving(true)}>
                <DatabaseIcon aria-hidden="true" />
                Back up now
              </Button>
            )}
            {may.manage && app.state !== 'stopped' && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    size="icon"
                    title="More actions"
                    aria-label="More actions"
                  >
                    <Ellipsis aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    disabled={!!action.busy}
                    onSelect={() => operate('stop')}
                  >
                    <Square aria-hidden="true" />
                    Stop
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </>
        )
      }
      tabs={tabs}
      tab={tab}
      error={error}
    >
      {confirmationDialog}
      <ErrorMessage message={action.error} />
      {list && !resource && <Nothing title="This database does not exist" />}
      {saving && resource && (
        <BackupDialog
          base={base}
          resource={resource}
          onClose={() => {
            setSaving(false)
            refresh()
          }}
        />
      )}
      {resource && tab === 'overview' && (
        <Columns
          side={
            <>
              <Section title="About it">
                <Card>
                  <Facts
                    items={[
                      ['Version', `${kind} ${resource.version}`],
                      !!server && ['Server', server],
                      !!app && [
                        'Memory limit',
                        app.memory_limit ? bytes(app.memory_limit) : 'None',
                      ],
                      [
                        'From the internet',
                        detail?.public ? 'Open' : 'Closed, only your apps',
                      ],
                    ]}
                  />
                </Card>
              </Section>
              {newest && (
                <Card>
                  <div>
                    <h2>
                      {kind} {newest} is available
                    </h2>
                    <p className="mt-1 text-[13px] text-muted-foreground">
                      {updateHint}
                    </p>
                  </div>
                  {updateButton}
                </Card>
              )}
            </>
          }
        >
          {app && (
            <>
              <Section title="Last hour">
                <Card>
                  <MemoryUse
                    app={app}
                    path={`${path}/memory-warning`}
                    editable={!!may.manage}
                    onSaved={refreshApps}
                  />
                </Card>
              </Section>
              <VolumeUse app={app} />
            </>
          )}
          {detail && (
            <Section
              title="Backups"
              action={<TabLink tab="backups">All backups</TabLink>}
            >
              <Card>
                <BackupDays detail={detail} size="large" />
                <Facts
                  items={[
                    [
                      'Last one',
                      last
                        ? `${last.text}, on ${last.destination_name}`
                        : 'None yet',
                    ],
                    [
                      'Next one',
                      next
                        ? new Date(next.next_run).toLocaleString(undefined, {
                            dateStyle: 'medium',
                            timeStyle: 'short',
                          })
                        : 'Not planned',
                    ],
                  ]}
                />
              </Card>
            </Section>
          )}
          {detail?.live_logs && detail.runtime && (
            <LastLines
              path={`${path}/logs`}
              label={`Last lines of ${resource.name}`}
            />
          )}
        </Columns>
      )}
      {resource && tab === 'connect' && (
        <Connect path={path} manage={!!may.manage} onChanged={refresh} />
      )}
      {resource && tab === 'backups' && (
        <DatabaseBackups
          project={project}
          resource={resource}
          list={list}
          detail={detail}
          hosts={hosts ?? []}
          refresh={refresh}
        />
      )}
      {resource && tab === 'settings' && (
        <>
          {may.manage && resource.engine === 'clickhouse' && (
            <ClickhouseSettings path={path} />
          )}
          <Section title="Version">
            <RowList>
              <Row
                title={
                  newest
                    ? `${kind} ${newest} is available`
                    : `${kind} ${resource.version}`
                }
                detail={
                  newest ? updateHint : 'There is no newer one of this version.'
                }
              >
                {newest && updateButton}
              </Row>
              {parseInt(engine!.version) > parseInt(resource.version) && (
                <Row
                  title={`${kind} ${engine!.version}`}
                  detail="Another main version. Restore a backup into a new database, then switch your apps over."
                >
                  <Button asChild size="sm">
                    <Link to="." search={{ tab: 'backups' } as never}>
                      Choose a backup
                    </Link>
                  </Button>
                </Row>
              )}
            </RowList>
          </Section>
          {home?.can_manage && (
            <Section title="Move">
              <RowList>
                <MoveServer
                  row
                  base={path}
                  name={resource.name}
                  kind="database"
                  onMoved={refresh}
                />
                <MoveApp
                  row
                  base={path}
                  name={resource.name}
                  project={project}
                  kind="database"
                />
              </RowList>
            </Section>
          )}
        </>
      )}
      {resource &&
        tab === 'logs' &&
        detail?.live_logs &&
        (detail.runtime ? (
          <LogStream path={`${path}/logs`} label={`Log of ${resource.name}`} />
        ) : (
          <Nothing title={`${resource.name} is not running yet`}>
            <p className="text-[13px] text-muted-foreground">
              Its output shows up here as soon as it has started.
            </p>
          </Nothing>
        ))}
      {resource && tab === 'logs' && (
        <EndedContainers
          path={`/projects/${project}/ended`}
          query={`database=${id}`}
        />
      )}
      {resource && tab === 'logs' && (
        <Section
          title="What happened"
          action={
            // Only a server without live logs needs to be asked each time.
            detail?.live_logs === false && (
              <Button
                disabled={!!action.busy}
                onClick={() => post('logs', '/operations', { action: 'logs' })}
              >
                Read the database log
              </Button>
            )
          }
        >
          {detail && !detail.jobs.length && (
            <p className="text-[13px] text-dim">Nothing yet.</p>
          )}
          {detail?.jobs.map((job) => (
            <CollapsibleSection
              key={job.id}
              title={`${jobNames[job.kind] ?? job.kind}, ${runState(job.state).label === 'Live' ? 'done' : runState(job.state).label.toLowerCase()}, ${ago(job.created)}`}
            >
              <pre
                tabIndex={0}
                aria-label="Output"
                className="max-h-80 overflow-auto rounded-lg border border-border bg-rail p-3 font-mono text-[12.5px] break-all whitespace-pre-wrap"
              >
                {job.log || 'No output.'}
              </pre>
              {job.state === 'unknown' && may.manage && (
                <div className="mt-3 flex flex-col items-start gap-2">
                  <p className="text-[13px] text-muted-foreground">
                    The server lost contact during this, so Kloud does not know
                    how it ended. Other jobs wait until that is checked.
                  </p>
                  <Button
                    disabled={!!action.busy}
                    onClick={async () => {
                      if (
                        await confirm({
                          title: 'Check the server now?',
                          description:
                            'A database that was only half restored is stopped and kept. Nothing is repeated.',
                          actionLabel: 'Check the server',
                        })
                      )
                        post('reconcile', '/reconcile', {
                          unknown_job: job.id,
                          confirm: true,
                        })
                    }}
                  >
                    Check the server
                  </Button>
                </div>
              )}
              {job.kind === 'import' &&
                job.has_import &&
                ['failed', 'cancelled'].includes(job.state) &&
                may.restore && (
                  <Button
                    className="mt-3"
                    variant="destructive"
                    disabled={!!action.busy}
                    onClick={async () => {
                      if (
                        await confirm({
                          title: 'Delete the uploaded file?',
                          description:
                            'Kloud forgets the upload. Keep your own copy of it.',
                          actionLabel: 'Delete upload',
                          variant: 'destructive',
                        })
                      )
                        void action.run('discard', () =>
                          api(`${path}/imports/${job.id}`, 'DELETE'),
                        )
                    }}
                  >
                    Delete the uploaded file
                  </Button>
                )}
            </CollapsibleSection>
          ))}
        </Section>
      )}
    </Page>
  )
}

interface PublicAccess {
  hostname: string
  port: number
  sources: string[]
  open: boolean
  error: string | null
  note?: string | null
}
function Connect({
  path,
  manage,
  onChanged,
}: {
  path: string
  manage: boolean
  onChanged: () => void
}) {
  const [turn, setTurn] = useState(0)
  const { data: credentials, error } = useLive<Credentials>(
    `${path}/credentials`,
    turn,
  )
  const { data: access } = useLive<{ public: PublicAccess | null }>(
    `${path}/public`,
    turn,
  )
  const action = useAction(() => {
    setTurn((n) => n + 1)
    onChanged()
  })
  const open = access?.public ?? null
  const login = credentials?.token ? 'token' : 'username and password'
  const [port, setPort] = useState(''),
    [sources, setSources] = useState('')
  const saved = open && `${open.port}/${open.sources.join()}`
  useEffect(() => {
    if (!open) return
    setPort(String(open.port))
    setSources(open.sources.join(', '))
  }, [saved])
  const save = () =>
    void action.run('save', () =>
      api(`${path}/public`, 'PUT', {
        ...(port ? { port: Number(port) } : {}),
        sources: sources.split(/[\s,]+/).filter(Boolean),
      }),
    )
  const fields = (
    <>
      <Field>
        <FieldLabel>Only these IP addresses</FieldLabel>
        <Input
          autoComplete="off"
          placeholder="203.0.113.7, 198.51.100.0/24"
          disabled={!manage}
          value={sources}
          onChange={(event) => setSources(event.target.value)}
        />
        <FieldDescription>
          {open
            ? 'Empty lets everyone try.'
            : 'Optional, used once it is open.'}
        </FieldDescription>
      </Field>
      {open && (
        <Field>
          <FieldLabel>Port</FieldLabel>
          <Input
            type="number"
            min={1}
            max={65535}
            disabled={!manage}
            value={port}
            onChange={(event) => setPort(event.target.value)}
          />
        </Field>
      )}
    </>
  )
  return (
    <>
      <ErrorMessage message={error || action.error} />
      <Columns
        side={
          access && (
            <Section title="From the internet">
              <Card>
                <SettingRow
                  title="Open to the internet"
                  detail={
                    open
                      ? `Anyone with the ${login} can connect, so leave it open only for as long as you need it.`
                      : `Closed. Turn it on to connect from your own computer with the ${login}.`
                  }
                  checked={!!open}
                  disabled={!manage || !!action.busy}
                  onChange={(on) =>
                    on
                      ? save()
                      : void action.run('close', () =>
                          api(`${path}/public`, 'DELETE'),
                        )
                  }
                />
                {open &&
                  (open.error ? (
                    <p role="alert" className="text-[13px] text-status-danger">
                      {open.error}
                    </p>
                  ) : (
                    <StateMark
                      state={open.open ? 'running' : 'deploying'}
                      label={open.open ? 'Open' : 'Opening'}
                    />
                  ))}
                {open?.note && (
                  <p className="text-[13px] text-muted-foreground">
                    {open.note}
                  </p>
                )}
                {manage && (
                  <Form
                    onSubmit={(event) => {
                      event.preventDefault()
                      // Saving is what opens it, and only the switch may.
                      if (open) save()
                    }}
                  >
                    {fields}
                    {open && (
                      <Button className="self-start" disabled={!!action.busy}>
                        Save
                      </Button>
                    )}
                  </Form>
                )}
              </Card>
            </Section>
          )
        }
      >
        {credentials && (
          <>
            <Section
              title="From your other apps"
              description="For apps on the same server that use the network of this database."
            >
              <Secrets credentials={credentials} from="apps" />
              {credentials.network && (
                <p className="text-[13px] text-muted-foreground">
                  Add the network <code>{credentials.network}</code> under
                  Settings of the app that connects.
                </p>
              )}
            </Section>
            {open && (
              <Section
                title="From your own computer"
                description="Through the internet, as long as it is open."
              >
                <Secrets
                  credentials={{ ...credentials, public: open }}
                  from="internet"
                />
              </Section>
            )}
            {!credentials.token && <Login credentials={credentials} />}
            <Examples engine={credentials.engine} />
          </>
        )}
      </Columns>
    </>
  )
}
/** For programs that ask for each part. As hidden as the whole address. */
function Login({ credentials }: { credentials: Credentials }) {
  const [shown, setShown] = useState(false),
    [error, setError] = useState('')
  const parts = [
    ['User', credentials.username],
    ['Password', credentials.password],
    ['Database', credentials.database],
    ['Host', credentials.hostname],
    ['Port', String(credentials.port)],
  ].filter(([, value]) => value) as [string, string][]
  return (
    <Section
      title="Login"
      description="For programs that ask for each part."
      action={
        <Button size="sm" onClick={() => setShown(!shown)}>
          {shown ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
          {shown ? 'Hide the login' : 'Show the login'}
        </Button>
      }
    >
      <ErrorMessage message={error} />
      <Card>
        <Facts
          items={parts.map(([label, value]) => [
            label,
            <span
              key={label}
              className="flex min-w-0 items-center justify-end gap-2"
            >
              <code className="min-w-0 break-all">
                {shown ? value : <Hidden what={label.toLowerCase()} />}
              </code>
              <CopyButton
                size="icon-sm"
                text={value}
                label={`Copy the ${label.toLowerCase()}`}
                onError={setError}
              />
            </span>,
          ])}
        />
      </Card>
    </Section>
  )
}
function Examples({ engine }: { engine: Credentials['engine'] }) {
  const examples = codeExamples(engine)
  const [name, setName] = useState(Object.keys(examples)[0])
  const [error, setError] = useState('')
  const code = name && examples[name]
  if (!code) return null
  return (
    <Section
      title="In your code"
      description="Save the address as a variable of your app first. Then the password is not in the code."
      action={
        <ToggleGroup
          type="single"
          value={name}
          aria-label="Language"
          onValueChange={(value) => value && setName(value)}
        >
          {Object.keys(examples).map((item) => (
            <ToggleGroupItem key={item} value={item}>
              {item}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      }
    >
      <ErrorMessage message={error} />
      <div className="flex items-start gap-2 rounded-xl border border-border bg-muted py-2 pr-2 pl-4">
        <pre
          tabIndex={0}
          aria-label={`Example for ${name}`}
          className="m-0 min-w-0 flex-1 overflow-x-auto py-1.5 font-mono text-[12.5px] leading-relaxed"
        >
          {code}
        </pre>
        <CopyButton text={code} label="Copy the example" onError={setError} />
      </div>
    </Section>
  )
}
function TabLink({ tab, children }: { tab: string; children: ReactNode }) {
  return (
    <Button asChild variant="link" className="text-[13px] font-normal">
      <Link to="." search={{ tab } as never}>
        {children}
      </Link>
    </Button>
  )
}
/** The end of the log, read once. The tab Logs follows it. */
function LastLines({ path, label }: { path: string; label: string }) {
  const [lines, setLines] = useState<LogLine[]>([])
  useEffect(() => {
    setLines([])
    const stream = new EventSource(organizationApiPath(path))
    const end = () => stream.close()
    stream.onmessage = (event) => {
      try {
        const { entries } = JSON.parse(event.data)
        // The first message only says that the log is open.
        if (!entries.length) return
        end()
        setLines(readLog(entries).slice(-6))
      } catch {
        end()
        /* The tab Logs says what is wrong. */
      }
    }
    stream.addEventListener('unavailable', end)
    stream.onerror = end
    return end
  }, [path])
  if (!lines.length) return null
  return (
    <Section
      title="Logs"
      action={
        <Button asChild size="sm">
          <Link to="." search={{ tab: 'logs' } as never}>
            Open the whole log
          </Link>
        </Button>
      }
    >
      <pre
        tabIndex={0}
        aria-label={label}
        className="m-0 overflow-x-auto rounded-xl border border-border bg-muted px-4 py-3 font-mono text-[12.5px] leading-[1.65]"
      >
        {lines.map((line) => (
          <span
            key={line.id}
            className={cn(
              'block',
              line.level === 'error' && 'text-status-danger',
              line.level === 'warn' && 'text-status-warning',
            )}
          >
            {line.text || ' '}
          </span>
        ))}
      </pre>
    </Section>
  )
}
const Hidden = ({ what }: { what: string }) => (
  <>
    <span aria-hidden="true">{'\u2022'.repeat(12)}</span>
    <span className="sr-only">Hidden {what}</span>
  </>
)
/** One address for most types. libSQL takes an address and a token. */
function Secrets({
  credentials,
  from,
}: {
  credentials: Credentials
  from: 'apps' | 'internet'
}) {
  const address = connectionString(credentials, from)
  if (!credentials.token) return <Secret value={address} />
  return (
    <>
      {[
        ['Address', address],
        ['Token', credentials.token],
      ].map(([label, value]) => (
        <Field key={label}>
          <span className="text-sm font-medium">{label}</span>
          <Secret value={value!} what={label!.toLowerCase()} />
        </Field>
      ))}
      <p className="max-w-[72ch] text-[13px] text-muted-foreground">
        Most apps call them <code>TURSO_DATABASE_URL</code> and{' '}
        <code>TURSO_AUTH_TOKEN</code>. The token does not expire.
      </p>
    </>
  )
}
/** All of it stays hidden, also its length, in case someone shares a screen. */
export function Secret({
  value,
  what = 'connection address',
}: {
  value: string
  what?: string
}) {
  const [shown, setShown] = useState(false),
    [error, setError] = useState('')
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-4 py-2.5">
        <code className="min-w-0 flex-1 text-[13px] break-all">
          {shown ? (
            value
          ) : (
            <>
              <span aria-hidden="true">{'\u2022'.repeat(24)}</span>
              <span className="sr-only">Hidden {what}</span>
            </>
          )}
        </code>
        <Button variant="ghost" onClick={() => setShown(!shown)}>
          {shown ? 'Hide' : 'Show'}
        </Button>
        <CopyButton
          variant="secondary"
          text={value}
          label={`Copy ${what}`}
          onError={setError}
        >
          Copy
        </CopyButton>
      </div>
      <ErrorMessage message={error} />
    </>
  )
}
