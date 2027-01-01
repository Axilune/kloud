import { useNavigate } from '@tanstack/react-router'
import { RotateCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '../api'
import { bytes, ErrorMessage, useLive } from '../components'
import { CopyButton } from '../components/copy-button'
import { runState, StateMark } from '../components/state-mark'
import { Card } from '../components/ui/card'
import { CollapsibleSection } from '../components/ui/collapsible'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { Button, Input } from '../components/ui/controls'
import { Field, FieldLabel } from '../components/ui/field'
import { Form } from '../components/ui/form'
import { Switch } from '../components/ui/switch'
import {
  BackupDestination,
  BackupPolicy,
  RestoreForm,
  type Destination,
  type Detail,
  type Host,
  type List,
} from '../database-forms'
import { activeTab, Facts, Nothing, Page, Row, RowList, Section } from '../page'
import { useAction } from '../use-action'
import { ago, operateApp, useWorkspace } from '../workspace'
import { connectionString, type Credentials } from './database-connect'

const jobNames: Record<string, string> = {
  create: 'Create',
  start: 'Start',
  stop: 'Stop',
  restart: 'Restart',
  logs: 'Read the log',
  backup: 'Backup',
  restore: 'Restore',
  import: 'Import',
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
  const navigate = useNavigate()
  const [turn, setTurn] = useState(0)
  const refresh = () => {
    setTurn((n) => n + 1)
    refreshApps()
  }
  const { data: list, error } = useLive<List>(base, turn)
  const { data: detail } = useLive<Detail>(path, turn)
  const { data: hosts } = useLive<Host[]>(`${base}/hosts/list`)
  const { data: destinations } = useLive<Destination[]>(
    `${base}/destinations/list`,
    turn,
  )
  const action = useAction(refresh)
  const { confirm, confirmationDialog } = useConfirmation()
  const [adding, setAdding] = useState(false)
  const resource = list?.resources.find((item) => item.id === id)
  const app = apps.find((item) => item.type === 'database' && item.id === id)
  const home = workspace?.projects.find((item) => item.slug === project)
  const may = resource?.permissions ?? {}
  const tabs = [
    { id: 'overview', label: 'Overview' },
    ...(may.reveal ? [{ id: 'connect', label: 'Connect' }] : []),
    { id: 'backups', label: 'Backups' },
    { id: 'logs', label: 'Logs' },
  ]
  const tab = activeTab(tabs, wanted)
  const places = (destinations ?? []).filter(
    (item) => item.connector_id === resource?.connector_id,
  )
  const archives = detail?.archives ?? []
  const last = archives.find((item) => item.state === 'complete')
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
          ? [{ label: home.name, to: `/projects/${project}` }]
          : []),
      ]}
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
      {resource && tab === 'overview' && (
        <div className="grid gap-4 desk:grid-cols-2">
          <Card>
            <h2>Where it lives</h2>
            <Facts
              items={[
                ['Version', `PostgreSQL ${resource.version}`],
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
                ['Last backup', last ? ago(last.created) : 'None yet'],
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
      {resource && tab === 'connect' && (
        <Connect path={path} manage={!!may.manage} onChanged={refresh} />
      )}
      {resource && tab === 'backups' && (
        <>
          <Section
            title="Schedule"
            action={
              list?.can_destinations && (
                <Button onClick={() => setAdding(!adding)}>
                  Add a place for backups
                </Button>
              )
            }
          >
            {adding && (
              <BackupDestination
                base={base}
                hosts={hosts ?? []}
                onSaved={() => {
                  setAdding(false)
                  refresh()
                }}
              />
            )}
            {!!detail?.policies.length && (
              <RowList>
                {detail.policies.map((policy) => (
                  <Row
                    key={policy.id}
                    title={policy.name}
                    detail={
                      policy.enabled
                        ? `Next one ${new Date(policy.next_run).toLocaleString()}`
                        : 'Only when you start it'
                    }
                  >
                    {may.backup && (
                      <>
                        <Switch
                          aria-label={`Run ${policy.name} on schedule`}
                          checked={policy.enabled}
                          disabled={!!action.busy}
                          onCheckedChange={(enabled) =>
                            void action.run('policy', () =>
                              api(`${path}/policies/${policy.id}`, 'PUT', {
                                enabled,
                              }),
                            )
                          }
                        />
                        <Button
                          disabled={!!action.busy}
                          onClick={() =>
                            post('backup', '/backups', { policy: policy.id })
                          }
                        >
                          Back up now
                        </Button>
                      </>
                    )}
                  </Row>
                ))}
              </RowList>
            )}
            {may.backup &&
              (places.length ? (
                <CollapsibleSection title="Add a schedule">
                  <BackupPolicy
                    resource={resource}
                    base={base}
                    destinations={places}
                    onSaved={refresh}
                  />
                </CollapsibleSection>
              ) : (
                destinations &&
                !adding && (
                  <Nothing title="No place for backups yet">
                    <p className="max-w-[56ch] text-[13px] text-muted-foreground">
                      {list?.can_destinations
                        ? 'Add a folder on the server or an S3 storage first. Storage somewhere else survives when the server is lost.'
                        : 'Ask the person who runs this project to add one.'}
                    </p>
                  </Nothing>
                )
              ))}
          </Section>
          <Section title="Restore points">
            {archives.length ? (
              <RowList>
                {archives.map((archive) => (
                  <Row
                    key={archive.id}
                    title={new Date(archive.created).toLocaleString()}
                    detail={
                      <>
                        {archive.destination_name},{' '}
                        {archive.state === 'complete'
                          ? bytes(archive.metadata.size ?? 0)
                          : archive.state}
                        {archive.metadata.error && (
                          <span className="block text-status-danger">
                            {archive.metadata.error}
                          </span>
                        )}
                      </>
                    }
                  >
                    {may.restore && archive.state === 'complete' && (
                      <RestoreForm
                        base={base}
                        source={id}
                        archive={archive.id}
                        hosts={hosts ?? []}
                        defaultHost={resource.connector_id}
                        onSaved={(made) => {
                          refresh()
                          void navigate({
                            to: '/projects/$projectSlug/databases/$databaseId',
                            params: { projectSlug: project, databaseId: made },
                          })
                        }}
                      />
                    )}
                  </Row>
                ))}
              </RowList>
            ) : (
              <p className="text-[13px] text-dim">No backups yet.</p>
            )}
          </Section>
        </>
      )}
      {resource && tab === 'logs' && (
        <Section
          title="What happened"
          action={
            <Button
              disabled={!!action.busy}
              onClick={() => post('logs', '/operations', { action: 'logs' })}
            >
              Read the database log
            </Button>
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
        {credentials && <Secret value={connectionString(credentials)} />}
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
              <Secret
                value={connectionString(
                  { ...credentials, public: open },
                  'internet',
                )}
              />
            )}
            <p className="max-w-[72ch] text-[13px] text-muted-foreground">
              Anyone with the username and password can connect. The connection
              is not encrypted, so keep sensitive data out of it. {open.note}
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
            Closed. Turn it on to connect from your own computer with the
            username and password.
          </p>
        )}
      </Section>
    </>
  )
}
/** All of it stays hidden, also its length, in case someone shares a screen. */
function Secret({ value }: { value: string }) {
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
              <span className="sr-only">Hidden connection address</span>
            </>
          )}
        </code>
        <Button variant="ghost" onClick={() => setShown(!shown)}>
          {shown ? 'Hide' : 'Show'}
        </Button>
        <CopyButton
          variant="secondary"
          text={value}
          label="Copy connection address"
          onError={setError}
        >
          Copy
        </CopyButton>
      </div>
      <ErrorMessage message={error} />
    </>
  )
}
