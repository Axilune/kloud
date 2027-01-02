import { AppSwitcher, ProjectArrows } from '../app-switcher'
import type { Domain } from '@kloud/protocol/platform'
import { Link, useNavigate } from '@tanstack/react-router'
import { Ellipsis, Globe, RotateCw, Upload } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu'
import { useEffect, useState, type FormEvent } from 'react'
import { dockerfileArguments } from '@kloud/protocol/dockerfiles'
import { environmentChanges } from '@kloud/protocol/environment'
import {
  buildVariables,
  platformConfigSchema,
  type PlatformConfig,
} from '@kloud/protocol/platform'
import { api, type ContainerRow } from '../api'
import { ErrorMessage, useLive } from '../components'
import { runState, StateMark } from '../components/state-mark'
import { Card, TableCard } from '../components/ui/card'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { Button, Input } from '../components/ui/controls'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../components/ui/dialog'
import { Field, FieldLabel, FieldSet } from '../components/ui/field'
import { Form } from '../components/ui/form'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table'
import { ContainerOperations } from '../container-operations'
import { DeploySteps, shownSteps, type RunStep } from '../deploy-progress'
import { DeploymentPolicyFields } from '../deployment-policy-fields'
import { EnvironmentEditor } from '../environment-editor'
import { GitWebhook } from '../git-webhook'
import { activeTab, Facts, Nothing, Page, Row, RowList, Section } from '../page'
import {
  HostField,
  newConfig,
  RuntimeFields,
  SourceFields,
  type Host,
  type RuntimeSection,
} from '../service-configuration'
import { ServiceDomains } from '../service-domains'
import { ServiceListeners } from '../service-listeners'
import { SiteFiles } from '../site-files'
import { useAction } from '../use-action'
import { ago, duration, operateApp, useWorkspace } from '../workspace'
import { EndedContainers } from './ended-containers'
import { CommitMenu } from '../components/commit-menu'
import { AppLogs } from './logs'
import { Buckets, S3Connect } from './buckets'
import { isS3, s3Ports } from '@kloud/protocol/buckets'
import { MemoryUse, VolumeUse } from './usage'
import { MoveApp } from './move-app'
import { MoveServer } from './move-server'

interface Run {
  id: string
  revision: string
  status: string
  commit: string | null
  commit_url?: string | null
  created: string
  started: string | null
  finished: string | null
  log: string
  artifacts: Record<string, string> | null
  steps: RunStep[]
  reason: string | null
  cancellable: boolean
  cancelling: boolean
}
interface VariableRestart {
  /** Whether the saved variables only need a restart. */
  possible: boolean
  /** Variables that the running version was built with. */
  used: string[]
  /** Names that the build asks for. Null if that is not known. */
  fixed: string[] | null
}
interface History {
  can_reveal: boolean
  needs_deployment: boolean
  compose_targets?: Record<string, string>
  /** What the Dockerfile asked for with ARG when it was last built. */
  build_arguments?: string[] | null
  /** Missing if more than variables changed since the running version. */
  restart?: VariableRestart | null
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
  const draft = useDraft(base, history, !!service.can_deploy)
  const action = useAction(refresh)
  const { confirm, confirmationDialog } = useConfirmation()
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
    ...(service.type ? [{ id: 'deployments', label: 'Deployments' }] : []),
    ...(storage
      ? [
          { id: 'buckets', label: 'Buckets' },
          { id: 'connect', label: 'Connect' },
        ]
      : []),
    { id: 'logs', label: 'Logs' },
    ...(service.type ? [{ id: 'domains', label: 'Domains' }] : []),
    ...(can && config?.source.type === 'static'
      ? [{ id: 'files', label: 'Files' }]
      : []),
    ...(can && config && config.source.type !== 'static'
      ? [{ id: 'variables', label: 'Variables' }]
      : []),
    ...(can && config && !compose && config.source.type !== 'static'
      ? [{ id: 'storage', label: 'Storage' }]
      : []),
    ...(can ? [{ id: 'settings', label: 'Settings' }] : []),
  ]
  const tab = activeTab(tabs, wanted)
  const runs = history?.runs ?? []
  const current = runs.find((run) => ['queued', 'running'].includes(run.status))
  const live = runs.find((run) => run.status === 'succeeded')
  const newest = runs.find((run) => run.status !== 'skipped')
  const failed = !current && newest?.status === 'failed' ? newest : undefined
  const cancel =
    can && current?.cancellable
      ? () =>
          void action.run('cancel', () =>
            api(`${base}/runs/${current.id}/cancel`, 'POST', {}),
          )
      : undefined
  const latest = history?.revisions[0]?.id
  const { data: routes } = useLive<{ config: Domain }[]>(
    tab === 'settings' && service.type ? `${base}/domains` : null,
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
        actionLabel: 'Roll back',
      })
    )
      await deploy(run.revision, { rollback: run.id })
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
      actions={
        <>
          {address && (
            <Button asChild className="max-desk:hidden">
              <a href={address.url!} target="_blank" rel="noreferrer">
                <Globe aria-hidden="true" />
                Open site
              </a>
            </Button>
          )}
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
          {(address || (can && app && restartable)) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="icon"
                  className="desk:hidden"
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
                {can && app && restartable && (
                  <DropdownMenuItem
                    onSelect={() =>
                      void action.run('restart', () =>
                        operateApp(project, app, 'restart'),
                      )
                    }
                  >
                    Restart
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {can && latest && (
            <Button
              variant="primary"
              disabled={!!action.busy}
              onClick={() => void deploy(latest)}
            >
              <Upload aria-hidden="true" />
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
        <>
          {current && (
            <DeployCard
              run={current}
              replaces={!!live}
              busy={!!action.busy}
              onCancel={cancel}
            />
          )}
          {failed && (
            <section className="flex flex-col gap-3 rounded-xl border border-status-danger/40 bg-attention/50 px-5 py-4">
              <h2>The last deployment failed</h2>
              <p className="text-muted-foreground">
                {failed.reason}{' '}
                {live && 'The previous version is still in place.'}
              </p>
              <div className="flex flex-wrap gap-2">
                {can && latest && (
                  <Button
                    disabled={!!action.busy}
                    onClick={() => void deploy(latest)}
                  >
                    Try again
                  </Button>
                )}
                <Button asChild variant="ghost">
                  <RunLink id={failed.id}>See the log</RunLink>
                </Button>
              </div>
            </section>
          )}
          {can && history && !latest && (
            <Nothing title="Nothing to run yet">
              <Button asChild>
                <Link to="." search={{ tab: 'settings' }}>
                  Choose what to run
                </Link>
              </Button>
            </Nothing>
          )}
          {can &&
            latest &&
            history?.needs_deployment &&
            !current &&
            !failed && (
              <div className="flex flex-wrap items-center gap-3">
                <p role="status" className="text-[13px] text-muted-foreground">
                  {history.restart?.possible
                    ? 'The saved variables are not live yet. They only need a restart, not a new build.'
                    : 'There are saved changes that are not live yet. Deploy to use them.'}
                </p>
                {history.restart?.possible && (
                  <Button
                    disabled={!!action.busy}
                    onClick={() => void deploy(latest, { restart: true })}
                  >
                    Restart with new variables
                  </Button>
                )}
              </div>
            )}
          <div className="grid gap-4 desk:grid-cols-[2fr_3fr]">
            <Card>
              <h2>Where it lives</h2>
              <Facts
                items={[
                  [
                    'Address',
                    app?.addresses.length
                      ? app.addresses.map((item) =>
                          item.url ? (
                            <a
                              key={item.label}
                              href={item.url}
                              target="_blank"
                              rel="noreferrer"
                              className="block text-primary hover:underline"
                            >
                              {item.label}
                            </a>
                          ) : (
                            <span key={item.label} className="block">
                              {item.label}
                            </span>
                          ),
                        )
                      : 'Private',
                  ],
                  [
                    'Source',
                    config && latest ? describeSource(config) : app?.kind,
                  ],
                  ['Server', app?.servers.join(', ') || 'Not chosen yet'],
                  containers.length > 0 && [
                    'Inside the server',
                    <code key="name" className="text-[12.5px]">
                      {containers
                        // Other apps keep using the name without the release.
                        .map((item) =>
                          item.data.name.replace(/-release-[0-9a-f-]{36}$/, ''),
                        )
                        .join(', ')}
                    </code>,
                  ],
                  !!home &&
                    !home.standalone && [
                      'Project',
                      <Link
                        key="project"
                        to="/projects/$projectSlug"
                        params={{ projectSlug: project }}
                        className="text-primary hover:underline"
                      >
                        {home.name}
                      </Link>,
                    ],
                ]}
              />
            </Card>
            <Card>
              <h2>Last hour</h2>
              <div className="grid gap-5 sm:grid-cols-2">
                {app && (
                  <MemoryUse
                    app={app}
                    path={`${base}/memory-warning`}
                    editable={!!service.can_update}
                    onSaved={refreshApps}
                  />
                )}
                <Measure
                  label="CPU now"
                  value={
                    app?.cpu == null ? 'Not running' : `${app.cpu.toFixed(1)}%`
                  }
                />
              </div>
            </Card>
          </div>
          {app && <VolumeUse app={app} />}
          {!!runs.length && (
            <Section
              title="Deployments"
              action={
                <Button asChild variant="link" className="text-[13px]">
                  <Link to="." search={{ tab: 'deployments' }}>
                    See all
                  </Link>
                </Button>
              }
            >
              <RunTable
                runs={runs.slice(0, 4)}
                live={live?.id}
                busy={!!action.busy}
                onRollBack={can ? rollBack : undefined}
              />
            </Section>
          )}
        </>
      )}
      {tab === 'deployments' &&
        (runs.length ? (
          <>
            {current && (
              <DeployCard
                run={current}
                replaces={!!live}
                busy={!!action.busy}
                onCancel={cancel}
              />
            )}
            <RunTable
              runs={runs}
              live={live?.id}
              busy={!!action.busy}
              onRollBack={can ? rollBack : undefined}
            />
            {can &&
              latest &&
              config?.source.type === 'github' &&
              config.source.config.connection_id && (
                <DeployCommit
                  branch={config.source.config.branch}
                  busy={!!action.busy}
                  onDeploy={(commit) => void deploy(latest, { commit })}
                />
              )}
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
          <AppLogs project={project} containers={containers} name={name} />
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
          <Section
            title="Ports"
            description="For game servers and anything else that is not a website."
          >
            <ServiceListeners
              compose={compose}
              container={history?.container}
              composeTargets={history?.compose_targets}
              project={project}
              service={slug}
              containers={containers}
              canDeploy={can}
            />
          </Section>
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
          onPublished={refresh}
        />
      )}
      {tab === 'variables' && config && (
        <DraftForm
          base={base}
          draft={draft}
          latest={latest}
          confirm={confirm}
          onSaved={refresh}
          restart={current ? undefined : history?.restart}
        >
          <p className="max-w-[72ch] text-[13px] text-muted-foreground">
            {config.source.type === 'github'
              ? config.source.config.kind === 'static'
                ? 'Choose for each one if it is for the build. Values are stored encrypted.'
                : 'Your app can read these while it runs. The build gets the ones your Dockerfile asks for. Values are stored encrypted.'
              : 'Your app can read these while it runs. Values are stored encrypted.'}
          </p>
          <EnvironmentEditor
            key={latest ?? 'new'}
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
        </DraftForm>
      )}
      {tab === 'storage' && config && (
        <DraftForm
          base={base}
          draft={draft}
          latest={latest}
          confirm={confirm}
          onSaved={refresh}
        >
          <p className="max-w-[72ch] text-[13px] text-muted-foreground">
            Files in these folders survive a new deployment. Everything else in
            the app starts fresh each time.
          </p>
          <Runtime sections={['volumes']} draft={draft} latest={latest} />
        </DraftForm>
      )}
      {tab === 'settings' && (
        <>
          <DraftForm
            base={base}
            draft={draft}
            latest={latest}
            confirm={confirm}
            onSaved={refresh}
          >
            {draft.config && (
              <>
                <SourceFields
                  config={draft.config}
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
                <HostField
                  config={draft.config}
                  onChange={draft.setConfig}
                  hosts={hosts ?? []}
                />
                {!compose && (
                  <Runtime
                    sections={['resources', 'ports', 'networks', 'health']}
                    draft={draft}
                    latest={latest}
                  />
                )}
                <DeploymentPolicyFields
                  value={draft.config.deployment}
                  onChange={(deployment) =>
                    draft.setConfig({ ...draft.config!, deployment })
                  }
                  port={routes?.[0]?.config.port}
                  obstacle={takeoverObstacle(
                    draft.config,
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
                  fromGit={draft.config.source.type === 'github'}
                />
              </>
            )}
          </DraftForm>
          {latest &&
            config?.source.type === 'github' &&
            config.source.config.connection_id && (
              <GitWebhook project={project} slug={slug} />
            )}
          {home?.can_manage && (
            <MoveApp base={base} name={name} project={project} kind="app" />
          )}
          {home?.can_manage && (
            <MoveServer base={base} name={name} kind="app" />
          )}
          {home?.can_manage && (
            <DeleteApp base={base} name={name} onDeleted={refreshApps} />
          )}
        </>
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
function describeSource({ source }: PlatformConfig) {
  if (source.type === 'image') return source.image
  if (source.type === 'compose') return 'Compose file'
  if (source.type === 'static') return 'Uploaded site'
  return `${source.config.repository}, branch ${source.config.branch}`
}
function Measure({
  label,
  value,
  children,
}: {
  label: string
  value: string
  children?: React.ReactNode
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[13px] text-muted-foreground">{label}</span>
      <span className="text-[15px] font-semibold">{value}</span>
      {children}
    </div>
  )
}

/** One deployment with its log, which has its own page. */
function RunLink({ id, ...props }: { id: string; children: string }) {
  return (
    <Link
      {...props}
      to="/deployments/$deploymentId"
      params={{ deploymentId: id }}
    />
  )
}
function DeployCard({
  run,
  replaces,
  busy,
  onCancel,
}: {
  run: Run
  replaces: boolean
  busy: boolean
  onCancel?: () => void
}) {
  const active = shownSteps(run.steps).find((step) => step.state === 'active')
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 aria-live="polite">
            {run.cancelling ? 'Cancelling' : (active?.title ?? 'Deploying')}
          </h2>
          <p className="mt-1 text-[13px] text-muted-foreground">
            {run.commit && (
              <CommitMenu
                commit={run.commit}
                url={run.commit_url}
                className="mr-1 text-foreground"
              />
            )}
            {run.cancelling
              ? 'The server stops it and cleans up.'
              : replaces &&
                'The current version is replaced once the new one is ready.'}
          </p>
        </div>
        <div className="flex gap-2">
          <Button asChild>
            <RunLink id={run.id}>Watch log</RunLink>
          </Button>
          {onCancel && (
            <Button variant="destructive" disabled={busy} onClick={onCancel}>
              Cancel
            </Button>
          )}
        </div>
      </div>
      <DeploySteps steps={run.steps} />
    </Card>
  )
}

function RunTable({
  runs,
  live,
  busy,
  onRollBack,
}: {
  runs: Run[]
  live?: string
  busy: boolean
  onRollBack?: (run: Run) => void
}) {
  return (
    <TableCard>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Version</TableHead>
            <TableHead>Result</TableHead>
            <TableHead className="max-sm:hidden">Took</TableHead>
            <TableHead className="max-sm:hidden">When</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {runs.map((run) => {
            const result = runState(run.status)
            const replaced = run.status === 'succeeded' && run.id !== live
            const working = ['queued', 'running'].includes(run.status)
            return (
              <TableRow key={run.id}>
                <TableCell>
                  {run.commit ? (
                    <CommitMenu
                      commit={run.commit}
                      url={run.commit_url}
                      className="text-[13px]"
                    />
                  ) : (
                    <code className="text-[13px]">
                      {run.revision.slice(0, 7)}
                    </code>
                  )}
                  <span className="block text-[13px] text-dim sm:hidden">
                    {ago(run.created)}
                  </span>
                </TableCell>
                <TableCell>
                  {replaced ? (
                    <span className="text-[13px] text-muted-foreground">
                      Replaced
                    </span>
                  ) : (
                    <StateMark
                      state={result.state}
                      label={run.cancelling ? 'Cancelling' : result.label}
                    />
                  )}
                </TableCell>
                <TableCell className="text-muted-foreground max-sm:hidden">
                  {working
                    ? run.started
                      ? `${duration(run.started, Date.now())} so far`
                      : ''
                    : duration(run.started, run.finished)}
                </TableCell>
                <TableCell className="whitespace-nowrap text-muted-foreground max-sm:hidden">
                  <time
                    dateTime={run.created}
                    title={new Date(run.created).toLocaleString()}
                  >
                    {ago(run.created)}
                  </time>
                </TableCell>
                <TableCell>
                  <div className="flex justify-end gap-1">
                    {replaced && run.artifacts && onRollBack && (
                      <Button disabled={busy} onClick={() => onRollBack(run)}>
                        Roll back
                      </Button>
                    )}
                    <Button asChild variant="ghost">
                      <RunLink id={run.id}>
                        {working ? 'Watch' : run.reason ? 'Why' : 'View'}
                      </RunLink>
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </TableCard>
  )
}
function DeployCommit({
  branch,
  busy,
  onDeploy,
}: {
  branch: string
  busy: boolean
  onDeploy: (commit: string) => void
}) {
  const [commit, setCommit] = useState('')
  return (
    <Form
      className="flex-row flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        onDeploy(commit)
      }}
    >
      <Field className="max-w-md">
        <FieldLabel>Deploy another commit of {branch}</FieldLabel>
        <Input
          required
          pattern="[a-f0-9]{40}"
          placeholder="Full commit id"
          value={commit}
          onChange={(event) => setCommit(event.target.value.trim())}
        />
      </Field>
      <Button disabled={busy}>Deploy this commit</Button>
    </Form>
  )
}

/** The saved settings, and what the person changed in them since. */
function useDraft(base: string, history: History | undefined, can: boolean) {
  const latest = history?.revisions[0]?.id
  const [config, setValue] = useState<PlatformConfig>(),
    [saved, setSaved] = useState<PlatformConfig>(),
    [loaded, setLoaded] = useState<string>(),
    [original, setOriginal] = useState<Record<string, string>>({}),
    [plaintext, setPlaintext] = useState(false),
    [changed, setChanged] = useState(false),
    [error, setError] = useState('')
  useEffect(() => {
    if (!can || !history || loaded === (latest ?? 'new')) return
    if (!latest) {
      setValue(newConfig())
      setLoaded('new')
      return
    }
    let cancelled = false
    void api<PlatformConfig>(`${base}/configuration/${latest}`)
      .then((value) => {
        if (cancelled) return
        setValue(value)
        setSaved(value)
        setOriginal(value.runtime.environment)
        setPlaintext(false)
        setChanged(false)
        setLoaded(latest)
      })
      .catch((e) => !cancelled && setError(e.message))
    return () => {
      cancelled = true
    }
  }, [can, base, latest, !!history, loaded])
  return {
    config,
    saved,
    original,
    plaintext,
    changed,
    error,
    setConfig: (value: PlatformConfig) => {
      setValue(value)
      setChanged(true)
    },
    reveal: (values: Record<string, string>) => {
      setOriginal(values)
      setPlaintext(true)
    },
  }
}
type Draft = ReturnType<typeof useDraft>

function Runtime({
  sections,
  draft,
  latest,
}: {
  sections: RuntimeSection[]
  draft: Draft
  latest?: string
}) {
  const config = draft.config!
  return (
    <RuntimeFields
      key={latest ?? 'new'}
      sections={sections}
      compact={sections.includes('resources')}
      value={config.runtime}
      onChange={(runtime) => draft.setConfig({ ...config, runtime })}
    />
  )
}

/** Whether the draft changes nothing but variables. */
function onlyVariables({ config, saved }: Draft) {
  const rest = (value?: PlatformConfig) =>
    value &&
    JSON.stringify({
      ...value,
      variable_types: undefined,
      runtime: { ...value.runtime, environment: undefined },
    })
  return rest(config) === rest(saved)
}

/** Saving keeps the running version, so deploying is offered beside it. */
function DraftForm({
  base,
  draft,
  latest,
  confirm,
  onSaved,
  restart,
  children,
}: {
  base: string
  draft: Draft
  latest?: string
  confirm: ReturnType<typeof useConfirmation>['confirm']
  onSaved: () => void
  /** For variables, which can be used without a new build. */
  restart?: VariableRestart | null
  children: React.ReactNode
}) {
  const { busy, error, run } = useAction(onSaved)
  const [message, setMessage] = useState('')
  const built =
    restart && draft.changed && draft.config && onlyVariables(draft)
      ? [
          ...new Set([
            ...restart.used,
            ...buildVariables(draft.config, restart.fixed),
          ]),
        ]
      : undefined
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const submitter = (event.nativeEvent as SubmitEvent)
      .submitter as HTMLButtonElement | null
    const restarts = submitter?.value === 'restart'
    const deploy = submitter?.value !== 'save'
    setMessage('')
    const parsed = platformConfigSchema.safeParse(draft.config)
    const done = await run(submitter?.value || 'deploy', async () => {
      if (!parsed.success)
        throw new Error(
          parsed.error.issues
            .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
            .join('; '),
        )
      const { removed } = environmentChanges(
        draft.original,
        parsed.data.runtime.environment,
      )
      if (
        removed.length &&
        !(await confirm({
          title: 'Remove these variables?',
          description: `${removed.join(', ')} will be gone from the next deployment on.`,
          actionLabel: 'Remove and save',
          variant: 'destructive',
        }))
      )
        throw new Error('Nothing was saved.')
      const { id } = await api<{ id: string }>(`${base}/configuration`, 'PUT', {
        config: parsed.data,
        previous: latest,
        confirmed_removals: removed,
        plaintext_environment: draft.plaintext,
      })
      if (deploy)
        await api(`${base}/deploy`, 'POST', {
          revision: id,
          request_key: crypto.randomUUID(),
          ...(restarts && { restart: true }),
        })
    })
    if (done)
      setMessage(
        restarts
          ? 'Saved. The app restarts with the new variables.'
          : deploy
            ? 'Saved. The new version is being deployed.'
            : 'Saved. It is used from the next deployment on.',
      )
  }
  return (
    <Form onSubmit={(event) => void submit(event)}>
      <FieldSet disabled={!!busy} className="flex min-w-0 flex-col gap-5">
        {children}
      </FieldSet>
      <ErrorMessage message={error} />
      <div className="flex flex-wrap items-center gap-2">
        <Button value="deploy" variant="primary" disabled={!!busy}>
          {busy === 'deploy' ? 'Saving…' : 'Save and deploy'}
        </Button>
        {built && !built.length && (
          <Button value="restart" disabled={!!busy}>
            {busy === 'restart' ? 'Saving…' : 'Save and restart'}
          </Button>
        )}
        <Button value="save" disabled={!!busy || !draft.changed}>
          {busy === 'save' ? 'Saving…' : 'Only save'}
        </Button>
        <p role="status" className="text-[13px] text-muted-foreground">
          {message}
        </p>
      </div>
      {!!built?.length && restart?.fixed && (
        <p className="max-w-[72ch] text-[13px] text-muted-foreground">
          {built.join(', ')} {built.length === 1 ? 'is' : 'are'} used while
          building, so changes need a deployment. If all variables are only for
          the running app, a restart is enough.
        </p>
      )}
    </Form>
  )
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
    <Section
      title="Delete this app"
      description="Stops it and removes its containers, addresses and history. Files in its storage stay on the server."
      action={
        <Button variant="destructive" onClick={() => setOpen(true)}>
          Delete app
        </Button>
      }
    >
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
    </Section>
  )
}
