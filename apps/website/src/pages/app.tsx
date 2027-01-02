import { AppSwitcher, ProjectArrows } from '../app-switcher'
import type { Domain } from '@kloud/protocol/platform'
import { Link, useNavigate } from '@tanstack/react-router'
import { Ellipsis, Rocket, RotateCw, Trash2 } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu'
import { useState } from 'react'
import { dockerfileArguments } from '@kloud/protocol/dockerfiles'
import type { PlatformConfig } from '@kloud/protocol/platform'
import { api, type ContainerRow } from '../api'
import { ErrorMessage, useLive } from '../components'
import { StateMark } from '../components/state-mark'
import { Badge } from '../components/ui/badge'
import { Card } from '../components/ui/card'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { Button, Input } from '../components/ui/controls'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../components/ui/dialog'
import { Field, FieldLabel } from '../components/ui/field'
import { Form } from '../components/ui/form'
import { ContainerOperations } from '../container-operations'
import { DeploymentPolicyFields } from '../deployment-policy-fields'
import { EnvironmentEditor } from '../environment-editor'
import { GitWebhook } from '../git-webhook'
import { activeTab, Nothing, Page, Parts, Row, RowList, Section } from '../page'
import {
  emptyRuntime,
  HealthFields,
  HostField,
  NetworkFields,
  PortFields,
  ResourceFields,
  SourceFields,
  VolumeFields,
  type Host,
} from '../service-configuration'
import { ServiceDomains, type AppRoute } from '../service-domains'
import { ServiceListeners } from '../service-listeners'
import { SiteFiles } from '../site-files'
import { useAction } from '../use-action'
import {
  ago,
  operateApp,
  useWorkspace,
  type AppRow,
  type ProjectRow,
} from '../workspace'
import { EndedContainers } from './ended-containers'
import { AppLogs } from './logs'
import { Buckets, S3Connect } from './buckets'
import { isS3, s3Ports } from '@kloud/protocol/buckets'
import {
  DraftBar,
  DraftForm,
  useDraft,
  type SharedName,
  type VariableRestart,
} from './app-draft'
import { AppOverview } from './app-overview'
import {
  DeployCard,
  RunHistory,
  runTitle,
  useRunNotes,
  working,
  type Run,
} from './app-runs'
import { MoveApp } from './move-app'
import { MoveServer } from './move-server'

interface History {
  can_reveal: boolean
  needs_deployment: boolean
  compose_targets?: Record<string, string>
  /** What the Dockerfile asked for with ARG when it was last built. */
  build_arguments?: string[] | null
  /** Missing if more than variables changed since the running version. */
  restart?: VariableRestart | null
  /** What its project shares with it. */
  shared?: SharedName[]
  /** What the server calls it, which stays when the app moves. */
  container?: string
  revisions: { id: string; created: string }[]
  runs: Run[]
}
export interface Service {
  slug: string
  name?: string
  type?: 'application' | 'compose'
  can_update?: boolean
  can_deploy?: boolean
}

const storagePorts = [
  { port: s3Ports.files, label: 'Files (S3)' },
  { port: s3Ports.console, label: 'Web console' },
]
export function AppPage({
  project,
  service,
  tab: wanted,
}: {
  project: string
  service: Service
  tab?: string
}) {
  const { slug } = service
  const name = service.name ?? slug
  const { list, apps, refresh: refreshApps } = useWorkspace()
  const [turn, setTurn] = useState(0)
  const refresh = () => {
    setTurn((n) => n + 1)
    refreshApps()
  }
  const base = `/projects/${project}/services/${slug}`
  const { data: history, error: historyError } = useLive<History>(
    service.type ? `${base}/configuration` : null,
    turn,
  )
  const { data: inventory } = useLive<ContainerRow[]>(
    `/projects/${project}/containers`,
    turn,
  )
  const { data: hosts } = useLive<Host[]>(
    service.can_deploy ? `/projects/${project}/hosts` : null,
  )
  const notes = useRunNotes(project, service.type ? slug : null)
  const action = useAction(refresh)
  const { confirm, confirmationDialog } = useConfirmation()
  const draft = useDraft({
    base,
    revisions: history?.revisions,
    can: !!service.can_deploy,
    restart: history?.runs.some(working) ? undefined : history?.restart,
    shared: history?.shared,
    confirm,
    onSaved: refresh,
  })
  const app = apps.find(
    (item) =>
      item.type === 'service' && item.project === project && item.slug === slug,
  )
  const home = list?.projects.find((item) => item.slug === project)
  const containers =
    inventory?.filter((item) => item.application === slug) ?? []
  const { config } = draft
  const compose =
    service.type === 'compose' ||
    config?.source.type === 'compose' ||
    (config?.source.type === 'github' &&
      config.source.config.kind === 'compose')
  const can = !!service.can_deploy
  const storage = can && !!history?.revisions.length && isS3(config?.source)
  const tabs = [
    { id: 'overview', label: 'Overview' },
    ...(can && config?.source.type === 'static'
      ? [{ id: 'files', label: 'Files' }]
      : []),
    ...(can && config && config.source.type !== 'static'
      ? [{ id: 'variables', label: 'Variables' }]
      : []),
    ...(service.type ? [{ id: 'deployments', label: 'Deployments' }] : []),
    ...(storage
      ? [
          { id: 'buckets', label: 'Buckets' },
          { id: 'connect', label: 'Connect' },
        ]
      : []),
    { id: 'logs', label: 'Logs' },
    ...(service.type ? [{ id: 'domains', label: 'Domains' }] : []),
    ...(can && config && !compose && config.source.type !== 'static'
      ? [{ id: 'storage', label: 'Storage' }]
      : []),
    ...(can ? [{ id: 'settings', label: 'Settings' }] : []),
  ]
  const tab = activeTab(tabs, wanted)
  const runs = history?.runs ?? []
  const current = runs.find(working)
  const live = runs.find((run) => run.status === 'succeeded')
  const cancel =
    can && current?.cancellable
      ? () =>
          void action.run('cancel', () =>
            api(`${base}/runs/${current.id}/cancel`, 'POST', {}),
          )
      : undefined
  const latest = history?.revisions[0]?.id
  const { data: routes } = useLive<AppRoute[]>(
    ['overview', 'settings'].includes(tab) && service.type
      ? `${base}/domains`
      : null,
  )
  // The address of S3 storage is for programs, a browser only sees an error.
  const address =
    app?.kind === 'S3 storage'
      ? undefined
      : app?.addresses.find((item) => item.url)

  const deploy = (revision: string, more: object = {}) =>
    action.run('deploy', () =>
      api(`${base}/deploy`, 'POST', {
        revision,
        request_key: crypto.randomUUID(),
        ...more,
      }),
    )
  async function rollBack(run: Run) {
    if (
      await confirm({
        title: 'Go back to this version?',
        description:
          'The code and settings of that version come back. Data in databases and storage stays as it is now.',
        actionLabel: 'Go back',
      })
    )
      await deploy(run.revision, { rollback: run.id })
  }
  const editing = ['variables', 'storage', 'settings'].includes(tab)
  const runtime = {
    value: config?.runtime ?? emptyRuntime,
    onChange: (value: PlatformConfig['runtime']) =>
      config && draft.setConfig({ ...config, runtime: value }),
  }
  const stop = async (target: AppRow) => {
    if (
      await confirm({
        title: `Stop ${name}?`,
        description:
          'Nobody can reach it until you start it again. Its files and settings stay.',
        actionLabel: 'Stop',
        variant: 'destructive',
      })
    )
      void action.run('stop', () => operateApp(project, target, 'stop'))
  }
  const restartable = !!app && ['running', 'failed'].includes(app.state)
  return (
    <Page
      title={name}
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
      switcher={<AppSwitcher app={app} title={name} tab={wanted} />}
      status={app && <StateMark state={app.state} />}
      lead={
        app &&
        !!app.servers.length && (
          <>
            {address && (
              <>
                <a href={address.url!} target="_blank" rel="noreferrer">
                  {address.label}
                </a>{' '}
              </>
            )}
            {address ? 'on' : 'On'} {app.servers.join(', ')}.
            {live &&
              ` ${runTitle(notes.get(live.id))}, ${ago(live.finished ?? live.created)}.`}
          </>
        )
      }
      bar={editing && <DraftBar draft={draft} />}
      actions={
        <>
          {can &&
            app &&
            (restartable ? (
              <Button
                className="max-desk:hidden"
                disabled={!!action.busy}
                onClick={() =>
                  void action.run('restart', () =>
                    operateApp(project, app, 'restart'),
                  )
                }
              >
                <RotateCw aria-hidden="true" />
                {action.busy === 'restart' ? 'Restarting…' : 'Restart'}
              </Button>
            ) : app.state === 'stopped' ? (
              <Button
                disabled={!!action.busy}
                onClick={() =>
                  void action.run('start', () =>
                    operateApp(project, app, 'start'),
                  )
                }
              >
                Start
              </Button>
            ) : null)}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="icon"
                className="desk:order-last"
                aria-label="More actions"
                disabled={!!action.busy}
              >
                <Ellipsis aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44 border-border">
              {address && (
                <DropdownMenuItem asChild>
                  <a href={address.url!} target="_blank" rel="noreferrer">
                    Open site
                  </a>
                </DropdownMenuItem>
              )}
              <DropdownMenuItem asChild>
                <Link to="." search={{ tab: 'logs' }}>
                  Read the log
                </Link>
              </DropdownMenuItem>
              {can && app && restartable && (
                <>
                  <DropdownMenuItem
                    className="desk:hidden"
                    onSelect={() =>
                      void action.run('restart', () =>
                        operateApp(project, app, 'restart'),
                      )
                    }
                  >
                    Restart
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => void stop(app)}>
                    Stop
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          {can && latest && (
            <Button
              variant="primary"
              disabled={!!action.busy}
              onClick={() => void deploy(latest)}
            >
              <Rocket aria-hidden="true" />
              Deploy
            </Button>
          )}
        </>
      }
      tabs={tabs}
      tab={tab}
      error={historyError}
    >
      {confirmationDialog}
      <ErrorMessage message={action.error || draft.error} />
      {tab === 'overview' && (
        <AppOverview
          base={base}
          app={app}
          home={home}
          config={config}
          runs={runs}
          notes={notes}
          containers={containers}
          routes={routes}
          known={!!history}
          latest={latest}
          needsDeployment={!!history?.needs_deployment}
          restartable={!!history?.restart?.possible}
          busy={!!action.busy}
          can={can}
          canUpdate={!!service.can_update}
          onDeploy={() => latest && void deploy(latest)}
          onRestart={() => latest && void deploy(latest, { restart: true })}
          onRollBack={(run) => void rollBack(run)}
          onCancel={cancel}
          onSaved={refreshApps}
        />
      )}
      {tab === 'deployments' &&
        (runs.length ? (
          <>
            {current && (
              <DeployCard
                run={current}
                note={notes.get(current.id)}
                replaces={!!live}
                busy={!!action.busy}
                onCancel={cancel}
              />
            )}
            <RunHistory
              project={project}
              slug={slug}
              runs={runs}
              notes={notes}
              live={live?.id}
              busy={!!action.busy}
              pushes={
                can &&
                latest &&
                config?.source.type === 'github' &&
                config.source.config.connection_id
                  ? {
                      branch: config.source.config.branch,
                      paths: config.source.config.watch_paths,
                    }
                  : undefined
              }
              onRollBack={can ? (run) => void rollBack(run) : undefined}
              onDeployCommit={(commit) => deploy(latest!, { commit })}
            />
          </>
        ) : (
          history && <Nothing title="Not deployed yet" />
        ))}
      {tab === 'buckets' && (
        <Buckets
          base={base}
          source={config?.source}
          reveal={!!history?.can_reveal}
        />
      )}
      {tab === 'connect' && config && latest && (
        <S3Connect
          base={base}
          container={history?.container ?? `kloud-${project}-${slug}`}
          networks={config.runtime.networks}
          revision={latest}
          reveal={!!history?.can_reveal}
        />
      )}
      {tab === 'logs' && (
        <>
          <AppLogs
            project={project}
            containers={containers}
            name={name}
            marks={runs
              .filter((run) => run.status === 'succeeded' && run.finished)
              .map((run) => ({
                at: run.finished!,
                text: `${runTitle(notes.get(run.id))} went live`,
              }))}
          />
          <EndedContainers
            path={`/projects/${project}/ended`}
            query={`service=${encodeURIComponent(slug)}`}
          />
          {!!containers.length && (
            <Section title="Containers">
              <RowList>
                {containers.map((item) => (
                  <Row
                    key={`${item.connector_id}/${item.container_id}`}
                    title={item.data.name}
                    detail={`${item.connector_name}, ${item.stale ? 'not reachable' : item.data.state}`}
                  >
                    <ContainerOperations
                      scope={{ kind: 'project', project }}
                      container={item}
                    />
                  </Row>
                ))}
              </RowList>
            </Section>
          )}
        </>
      )}
      {tab === 'domains' && (
        <>
          <ServiceDomains
            project={project}
            slug={slug}
            canDeploy={can}
            containers={containers}
            hosts={hosts ?? []}
            ports={storage ? storagePorts : undefined}
          />
          <ServiceListeners
            compose={compose}
            container={history?.container}
            composeTargets={history?.compose_targets}
            project={project}
            service={slug}
            containers={containers}
            canDeploy={can}
          />
        </>
      )}
      {tab === 'files' && config && (
        <SiteFiles
          project={project}
          service={slug}
          config={config}
          previous={latest}
          hosts={hosts ?? []}
          onChange={draft.setConfig}
          published={live?.created}
          onPublished={refresh}
        />
      )}
      {tab === 'variables' && config && (
        <DraftForm draft={draft}>
          <p className="max-w-[72ch] text-[13px] text-muted-foreground">
            {config.source.type === 'github'
              ? config.source.config.kind === 'static'
                ? 'Choose for each one if it is for the build. Values are stored encrypted.'
                : 'Your app can read these while it runs. The build gets the ones your Dockerfile asks for. Values are stored encrypted.'
              : 'Your app can read these while it runs. Values are stored encrypted.'}
          </p>
          <EnvironmentEditor
            key={draft.version}
            value={config.runtime.environment}
            types={config.variable_types}
            original={draft.saved && draft.original}
            originalTypes={draft.saved?.variable_types}
            builds={
              config.source.type === 'github'
                ? config.source.config.kind
                : undefined
            }
            asked={
              config.source.type === 'github' && config.source.config.dockerfile
                ? dockerfileArguments(config.source.config.dockerfile)
                : (history?.build_arguments ?? undefined)
            }
            onChange={(environment, types) =>
              draft.setConfig({
                ...config,
                runtime: { ...config.runtime, environment },
                variable_types: types,
              })
            }
            revealUrl={
              history?.can_reveal && latest
                ? `${base}/variables/${latest}`
                : undefined
            }
            onReveal={draft.reveal}
          />
          <FromProject
            project={project}
            home={home}
            shared={history?.shared ?? []}
            own={config.runtime.environment}
          />
        </DraftForm>
      )}
      {tab === 'storage' && config && (
        <DraftForm draft={draft}>
          <VolumeFields
            {...runtime}
            sizes={app?.volumes ?? []}
            server={app?.servers[0]}
          />
        </DraftForm>
      )}
      {tab === 'settings' && config && (
        <DraftForm draft={draft}>
          <Parts
            label="Parts of the settings"
            parts={[
              {
                id: 'code',
                title: 'Code',
                content: (
                  <Section title="Code">
                    <Card>
                      <SourceFields
                        config={config}
                        project={project}
                        service={slug}
                        onChange={draft.setConfig}
                        saved={
                          history?.can_reveal && latest
                            ? () => api(`${base}/secrets/${latest}`)
                            : undefined
                        }
                        serviceType={service.type}
                      />
                    </Card>
                  </Section>
                ),
              },
              {
                id: 'deploying',
                title: 'Deploying',
                content: (
                  <Section title="Deploying">
                    {latest &&
                      config.source.type === 'github' &&
                      config.source.config.connection_id && (
                        <GitWebhook project={project} slug={slug} />
                      )}
                    <DeploymentPolicyFields
                      value={config.deployment}
                      onChange={(deployment) =>
                        draft.setConfig({ ...config, deployment })
                      }
                      port={routes?.[0]?.config.port}
                      obstacle={takeoverObstacle(
                        config,
                        compose,
                        !!routes?.length,
                      )}
                      services={
                        compose
                          ? composeServices(
                              `${history?.container ?? ''}-`,
                              containers,
                              history?.compose_targets ?? {},
                              routes ?? [],
                            )
                          : undefined
                      }
                      fromGit={config.source.type === 'github'}
                    />
                    <Card>
                      <HostField
                        config={config}
                        onChange={draft.setConfig}
                        hosts={hosts ?? []}
                      />
                    </Card>
                  </Section>
                ),
              },
              ...(compose
                ? []
                : [
                    {
                      id: 'resources',
                      title: 'Resources',
                      content: (
                        <Section title="Resources">
                          <Card>
                            <ResourceFields {...runtime} memory={app?.memory} />
                          </Card>
                        </Section>
                      ),
                    },
                    {
                      id: 'health',
                      title: 'Health check',
                      content: (
                        <Section title="Health check">
                          <Card>
                            <HealthFields {...runtime} />
                          </Card>
                        </Section>
                      ),
                    },
                    {
                      id: 'networks',
                      title: 'Networks and ports',
                      content: (
                        <div className="flex flex-col gap-[30px]">
                          <NetworkFields {...runtime} />
                          <PortFields {...runtime} />
                        </div>
                      ),
                    },
                  ]),
              ...(home?.can_manage
                ? [
                    {
                      id: 'move',
                      title: 'Move or delete',
                      content: (
                        <Section title="Move or delete">
                          <div data-saves-itself>
                            <RowList>
                              <MoveApp
                                row
                                base={base}
                                name={name}
                                project={project}
                                kind="app"
                              />
                              <MoveServer
                                row
                                base={base}
                                name={name}
                                kind="app"
                              />
                              <DeleteApp
                                base={base}
                                name={name}
                                onDeleted={refreshApps}
                              />
                            </RowList>
                          </div>
                        </Section>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        </DraftForm>
      )}
    </Page>
  )
}

/** Two versions at once need somewhere else to send visitors, and no storage. */
function takeoverObstacle(
  config: PlatformConfig,
  compose: boolean,
  hasDomain: boolean,
) {
  if (!hasDomain)
    return 'This needs a domain, because Kloud moves the visitors of it from the old version to the new one. Add one under Domains first.'
  if (compose) return
  if (config.runtime.ports.length)
    return 'Not possible while the app opens a port of the server itself, because two versions cannot use the same one. Its domain works without it.'
  if (config.runtime.volumes.some((volume) => !volume.readOnly))
    return 'Not possible for an app with storage, because two versions writing at once could damage its files.'
}
/** Names of the Compose services, as far as their containers give them away. */
function composeServices(
  prefix: string,
  containers: ContainerRow[],
  targets: Record<string, string>,
  routes: { config: Domain }[],
) {
  const released = new Map(
    Object.entries(targets).map(([name, container]) => [container, name]),
  )
  const found = new Map<string, number | undefined>()
  for (const { data } of containers) {
    const name =
      released.get(data.name) ??
      (data.name.startsWith(prefix)
        ? data.name.slice(prefix.length).replace(/-\d+$/, '')
        : data.name)
    found.set(
      name,
      routes.find((route) => route.config.container === data.name)?.config
        .port ?? found.get(name),
    )
  }
  return [...found].map(([name, port]) => ({ name, port }))
}
function DeleteApp({
  base,
  name,
  onDeleted,
}: {
  base: string
  name: string
  onDeleted: () => void
}) {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false),
    [typed, setTyped] = useState('')
  const { busy, error, run } = useAction(onDeleted)
  return (
    <Row
      icon={
        <Trash2
          className="size-4 shrink-0 self-center text-muted-foreground"
          aria-hidden="true"
        />
      }
      title="Delete this app"
      detail="Stops it and removes its containers, addresses and history. Files in its storage stay on the server."
    >
      <Button type="button" variant="destructive" onClick={() => setOpen(true)}>
        Delete app
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>Delete {name}?</DialogTitle>
          <DialogDescription>
            This cannot be undone. Type the name of the app to confirm.
          </DialogDescription>
          <Form
            onSubmit={(event) => {
              event.preventDefault()
              void run('delete', async () => {
                await api(`${base}?containers=remove`, 'DELETE')
                await navigate({ to: '/apps' })
              })
            }}
          >
            <Field>
              <FieldLabel>Name of the app</FieldLabel>
              <Input
                autoFocus
                autoComplete="off"
                placeholder={name}
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
              />
            </Field>
            <ErrorMessage message={error} />
            <DialogFooter>
              <Button type="button" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                disabled={!!busy || typed.trim() !== name}
              >
                {busy ? 'Deleting…' : 'Delete app'}
              </Button>
            </DialogFooter>
          </Form>
        </DialogContent>
      </Dialog>
    </Row>
  )
}

/** The variables that reach this app without being in its own list. */
function FromProject({
  project,
  home,
  shared,
  own,
}: {
  project: string
  home?: ProjectRow
  shared: SharedName[]
  own: Record<string, string>
}) {
  if (!shared.length) return null
  return (
    <Section
      title={`From the project ${home?.name ?? project}`}
      description="This app gets these too, from its next deployment or restart with new variables on. Add one with the same name above to use another value here."
      action={
        home?.can_manage && (
          <Button asChild>
            <Link
              to="/projects/$projectSlug"
              params={{ projectSlug: project }}
              search={{ tab: 'variables' }}
            >
              Open them
            </Link>
          </Button>
        )
      }
    >
      <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
        {shared.map(({ name }) => {
          const replaced = Object.hasOwn(own, name)
          return (
            <li key={name} className="max-w-full">
              <Badge
                variant="outline"
                className={
                  replaced
                    ? 'max-w-full border-warning-border bg-warning-surface text-status-warning'
                    : 'max-w-full text-muted-foreground'
                }
              >
                <span className="truncate font-mono">{name}</span>
                {replaced && 'uses its own'}
              </Badge>
            </li>
          )
        })}
      </ul>
    </Section>
  )
}
