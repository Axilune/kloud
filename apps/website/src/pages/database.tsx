import { AppSwitcher, ProjectArrows } from '../app-switcher'
import { RotateCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '../api'
import { ErrorMessage, useLive } from '../components'
import { CopyButton } from '../components/copy-button'
import { LogStream } from '../components/log-stream'
import { runState, StateMark } from '../components/state-mark'
import { Card } from '../components/ui/card'
import { CollapsibleSection } from '../components/ui/collapsible'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { Button, Input } from '../components/ui/controls'
import { Field, FieldLabel } from '../components/ui/field'
import { Form } from '../components/ui/form'
import { Switch } from '../components/ui/switch'
import {
  DatabaseBackups,
  lastBackup,
  type Detail,
  type Host,
  type List,
} from './database-backups'
import { databaseEngines } from '@kloud/protocol/databases'
import { activeTab, Facts, Nothing, Page, Section } from '../page'
import { useAction } from '../use-action'
import { ago, operateApp, useWorkspace } from '../workspace'
import { connectionString, type Credentials } from './database-connect'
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
  const { apps, list: workspace, refresh: refreshApps } = useWorkspace()
  const [turn, setTurn] = useState(0)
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
    ...(may.manage && resource?.engine === 'clickhouse'
      ? [{ id: 'settings', label: 'Settings' }]
      : []),
  ]
  const tab = activeTab(tabs, wanted)
  const last = lastBackup(detail)
  const newest = app?.update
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
      actions={
        may.manage &&
        app && (
          <>
            {app.state === 'stopped' ? (
              <Button
                variant="primary"
                disabled={!!action.busy}
                onClick={() =>
                  void action.run('start', () =>
                    operateApp(project, app, 'start'),
                  )
                }
              >
                Start
              </Button>
            ) : (
              <>
                <Button
                  disabled={!!action.busy}
                  onClick={() =>
                    void action.run('stop', () =>
                      operateApp(project, app, 'stop'),
                    )
                  }
                >
                  Stop
                </Button>
                <Button
                  disabled={!!action.busy}
                  onClick={() =>
                    void action.run('restart', () =>
                      operateApp(project, app, 'restart'),
                    )
                  }
                >
                  <RotateCw aria-hidden="true" />
                  Restart
                </Button>
              </>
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
      {resource && newest && tab === 'overview' && (
        <Card>
          <h2>
            {databaseEngines[resource.engine].label} {newest} is out
          </h2>
          <p className="max-w-[72ch] text-[13px] text-muted-foreground">
            This database runs {resource.version}. The update fixes security
            problems, keeps the data and restarts the database, usually within a
            minute. If the new version does not start, Kloud goes back to{' '}
            {resource.version}.
          </p>
          {may.manage && (
            <Button
              variant="primary"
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
          )}
        </Card>
      )}
      {resource && tab === 'overview' && (
        <div className="grid gap-4 desk:grid-cols-2">
          <Card>
            <h2>Where it lives</h2>
            <Facts
              items={[
                [
                  'Type',
                  `${databaseEngines[resource.engine].label} ${resource.version}`,
                ],
                [
                  'Server',
                  hosts?.find((item) => item.id === resource.connector_id)
                    ?.name ??
                    app?.servers.join(', ') ??
                    '',
                ],
                [
                  'From the internet',
                  detail?.public ? 'Open' : 'Closed, only your apps reach it',
                ],
                !!home && !home.standalone && ['Project', home.name],
              ]}
            />
          </Card>
          <Card>
            <h2>Backups</h2>
            <Facts
              items={[
                ['Last backup', last?.text ?? 'None yet'],
                last && ['Kept on', last.destination_name],
                [
                  'Next backup',
                  detail?.policies.find((item) => item.enabled)
                    ? new Date(
                        detail.policies.find((item) => item.enabled)!.next_run,
                      ).toLocaleString()
                    : 'Not planned',
                ],
              ]}
            />
          </Card>
        </div>
      )}
      {app && resource && tab === 'overview' && (
        <>
          <Card>
            <h2>Last hour</h2>
            <MemoryUse
              app={app}
              path={`${path}/memory-warning`}
              editable={!!may.manage}
              onSaved={refreshApps}
            />
          </Card>
          <VolumeUse app={app} />
        </>
      )}
      {resource && tab === 'overview' && home?.can_manage && (
        <MoveApp
          base={path}
          name={resource.name}
          project={project}
          kind="database"
        />
      )}
      {resource && tab === 'overview' && home?.can_manage && (
        <MoveServer
          base={path}
          name={resource.name}
          kind="database"
          onMoved={refresh}
        />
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
      {resource && tab === 'settings' && <ClickhouseSettings path={path} />}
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
  return (
    <>
      <ErrorMessage message={error || action.error} />
      <Section
        title="From your other apps"
        description="For apps on the same server that use the network of this database."
      >
        {credentials && <Secrets credentials={credentials} from="apps" />}
        {credentials?.network && (
          <p className="text-[13px] text-muted-foreground">
            Add the network <code>{credentials.network}</code> under Settings of
            the app that connects.
          </p>
        )}
      </Section>
      <Section
        title="From the internet"
        beside={
          access && (
            <Switch
              aria-label="Open to the internet"
              checked={!!open}
              disabled={!manage || !!action.busy}
              onCheckedChange={(on) =>
                on
                  ? save()
                  : void action.run('close', () =>
                      api(`${path}/public`, 'DELETE'),
                    )
              }
            />
          )
        }
      >
        {open ? (
          <>
            {open.error ? (
              <p role="alert" className="text-status-danger">
                {open.error}
              </p>
            ) : (
              <StateMark
                state={open.open ? 'running' : 'deploying'}
                label={open.open ? 'Open' : 'Opening'}
              />
            )}
            {credentials && (
              <Secrets
                credentials={{ ...credentials, public: open }}
                from="internet"
              />
            )}
            <p className="max-w-[72ch] text-[13px] text-muted-foreground">
              Anyone with the {login} can connect, so leave it open only for as
              long as you need it. {open.note}
            </p>
            {manage && (
              <Form
                className="grid items-end gap-4 sm:grid-cols-[140px_minmax(0,1fr)_auto]"
                onSubmit={(event) => {
                  event.preventDefault()
                  save()
                }}
              >
                <Field>
                  <FieldLabel>Port</FieldLabel>
                  <Input
                    type="number"
                    min={1}
                    max={65535}
                    value={port}
                    onChange={(event) => setPort(event.target.value)}
                  />
                </Field>
                <Field>
                  <FieldLabel>Only these IP addresses (optional)</FieldLabel>
                  <Input
                    autoComplete="off"
                    placeholder="203.0.113.7, 198.51.100.0/24"
                    value={sources}
                    onChange={(event) => setSources(event.target.value)}
                  />
                </Field>
                <Button disabled={!!action.busy}>Save</Button>
              </Form>
            )}
          </>
        ) : (
          <p className="text-[13px] text-muted-foreground">
            Closed. Turn it on to connect from your own computer with the{' '}
            {login}.
          </p>
        )}
      </Section>
    </>
  )
}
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
