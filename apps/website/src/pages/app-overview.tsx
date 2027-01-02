import type { PlatformConfig } from '@kloud/protocol/platform'
import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import type { ContainerRow } from '../api'
import { day } from '../certificate-dialog'
import { Callout } from '../components/callout'
import { StateIcon, type State } from '../components/state-mark'
import { Card } from '../components/ui/card'
import { Button } from '../components/ui/controls'
import { DeploySteps } from '../deploy-progress'
import { Columns, Facts, Nothing, Section } from '../page'
import { routeState, type AppRoute } from '../service-domains'
import { ago, type AppRow, type ProjectRow } from '../workspace'
import {
  DeployCard,
  RunLink,
  RunOrigin,
  RunTable,
  runTitle,
  working,
  type Run,
  type RunNotes,
} from './app-runs'
import { MemoryLimitButton, MemoryUse, VolumeUse } from './usage'

/** What runs now, how it is doing, and what to look after. */
export function AppOverview({
  base,
  app,
  home,
  config,
  runs,
  notes,
  containers,
  routes,
  known,
  latest,
  needsDeployment,
  restartable,
  busy,
  can,
  canUpdate,
  onDeploy,
  onRestart,
  onRollBack,
  onCancel,
  onSaved,
}: {
  base: string
  app?: AppRow
  home?: ProjectRow
  /** Only for who may deploy. */
  config?: PlatformConfig
  runs: Run[]
  notes: RunNotes
  containers: ContainerRow[]
  routes?: AppRoute[]
  /** Whether its history is loaded. */
  known: boolean
  latest?: string
  needsDeployment: boolean
  /** The saved variables only need a restart. */
  restartable: boolean
  busy: boolean
  can: boolean
  canUpdate: boolean
  onDeploy: () => void
  onRestart: () => void
  onRollBack: (run: Run) => void
  onCancel?: () => void
  onSaved: () => void
}) {
  const current = runs.find(working)
  const live = runs.find((run) => run.status === 'succeeded')
  const newest = runs.find((run) => run.status !== 'skipped')
  const failed = !current && newest?.status === 'failed' ? newest : undefined
  const before = runs.filter((run) => run !== live && run !== current)
  const previous = before.find(
    (run) => run.status === 'succeeded' && run.artifacts,
  )
  const branch =
    config?.source.type === 'github' ? config.source.config.branch : undefined
  return (
    <>
      {failed && (
        <Callout
          tone="danger"
          title="The last deployment failed"
          action={
            <>
              <Button asChild size="sm">
                <RunLink id={failed.id}>See the log</RunLink>
              </Button>
              {can && latest && (
                <Button size="sm" disabled={busy} onClick={onDeploy}>
                  Try again
                </Button>
              )}
            </>
          }
        >
          {failed.reason} {live && 'The previous version is still in place.'}
        </Callout>
      )}
      {can && latest && needsDeployment && !current && !failed && (
        <Callout
          tone="warning"
          title="There are saved changes that are not live yet"
          action={
            restartable ? (
              <Button size="sm" disabled={busy} onClick={onRestart}>
                Restart with new variables
              </Button>
            ) : (
              <Button size="sm" disabled={busy} onClick={onDeploy}>
                Deploy them
              </Button>
            )
          }
        >
          {restartable
            ? 'Only variables changed. They need a restart, not a new build.'
            : 'They are used from the next deployment on.'}
        </Callout>
      )}
      <Columns
        side={
          <>
            <Section title="Where it lives">
              <Card>
                <Places
                  app={app}
                  home={home}
                  config={latest ? config : undefined}
                  containers={containers}
                />
              </Card>
            </Section>
            {app && (
              <Checklist
                base={base}
                app={app}
                config={latest ? config : undefined}
                routes={routes}
                canUpdate={canUpdate}
                onSaved={onSaved}
              />
            )}
            {app && <VolumeUse app={app} />}
          </>
        }
      >
        {current && (
          <Section title="Now being deployed">
            <DeployCard
              run={current}
              note={notes.get(current.id)}
              replaces={!!live}
              busy={busy}
              onCancel={onCancel}
            />
          </Section>
        )}
        {can && known && !latest && (
          <Nothing title="Nothing to run yet">
            <Button asChild>
              <Link to="." search={{ tab: 'settings' }}>
                Choose what to run
              </Link>
            </Button>
          </Nothing>
        )}
        {live && (
          <Section
            title={app?.state === 'stopped' ? 'The last version' : 'Live now'}
            action={
              <Button asChild variant="link" className="text-[13px]">
                <RunLink id={live.id}>See this deployment</RunLink>
              </Button>
            }
          >
            <Card>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-[1_1_260px]">
                  <div className="text-[15px] font-semibold break-words">
                    {runTitle(notes.get(live.id))}
                  </div>
                  <div className="mt-0.5 text-[13px] text-muted-foreground">
                    <RunOrigin run={live} note={notes.get(live.id)}>
                      {branch && live.commit && ` on ${branch}`},{' '}
                      {ago(live.finished ?? live.created)}
                    </RunOrigin>
                  </div>
                </div>
                {can && previous && !current && (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => onRollBack(previous)}
                  >
                    Go back to the version before
                  </Button>
                )}
              </div>
              {live.steps?.length > 1 && <DeploySteps steps={live.steps} />}
            </Card>
          </Section>
        )}
        {app && (
          <Section title="Last hour">
            <Card>
              <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
                <MemoryUse
                  app={app}
                  path={`${base}/memory-warning`}
                  editable={false}
                  onSaved={onSaved}
                />
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 self-start">
                  <span className="font-medium">Processor</span>
                  <span className="text-[13px] text-muted-foreground tabular-nums">
                    {app.cpu == null
                      ? 'Not running'
                      : `${app.cpu.toFixed(1)}% now`}
                  </span>
                </div>
              </div>
            </Card>
          </Section>
        )}
        {!!before.length && (
          <Section
            title={live ? 'Before this one' : 'Deployments'}
            action={
              <Button asChild variant="link" className="text-[13px]">
                <Link to="." search={{ tab: 'deployments' }}>
                  See all
                </Link>
              </Button>
            }
          >
            <RunTable
              brief
              runs={before.slice(0, 4)}
              notes={notes}
              live={live?.id}
              busy={busy}
              onRollBack={can ? onRollBack : undefined}
            />
          </Section>
        )}
      </Columns>
    </>
  )
}

function describeSource({ source }: PlatformConfig) {
  if (source.type === 'image') return source.image
  if (source.type === 'compose') return 'Compose file'
  if (source.type === 'static') return 'Uploaded site'
  return `${source.config.repository}, ${source.config.branch}`
}
function Places({
  app,
  home,
  config,
  containers,
}: {
  app?: AppRow
  home?: ProjectRow
  config?: PlatformConfig
  containers: ContainerRow[]
}) {
  const [first, ...others] = app?.addresses ?? []
  const address = (item: { label: string; url: string | null }) =>
    item.url ? (
      <a
        key={item.label}
        href={item.url}
        target="_blank"
        rel="noreferrer"
        className="block text-primary hover:text-link-hover"
      >
        {item.label}
      </a>
    ) : (
      <span key={item.label} className="block">
        {item.label}
      </span>
    )
  return (
    <Facts
      items={[
        ['Address', first ? address(first) : 'Private'],
        !!others.length && ['Also at', others.map(address)],
        ['Code', config ? describeSource(config) : app?.kind],
        ['Server', app?.servers.join(', ') || 'Not chosen yet'],
        containers.length > 0 && [
          'Name for other apps',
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
              params={{ projectSlug: home.slug }}
              className="text-primary hover:text-link-hover"
            >
              {home.name}
            </Link>,
          ],
      ]}
    />
  )
}

/** What was arranged for the day that something breaks, and what was not. */
function Checklist({
  base,
  app,
  config,
  routes,
  canUpdate,
  onSaved,
}: {
  base: string
  app: AppRow
  config?: PlatformConfig
  routes?: AppRoute[]
  canUpdate: boolean
  onSaved: () => void
}) {
  const seamless = config?.deployment?.strategy === 'blue-green'
  const secure = routes?.filter(
    (route) => route.config.https && !route.cloudflare_tunnel,
  )
  const broken = secure?.find((route) => routeState(route).state === 'failed')
  const next = secure
    ?.filter((route) => route.certificate?.expires)
    .sort(
      (a, b) =>
        Date.parse(a.certificate!.expires!) -
        Date.parse(b.certificate!.expires!),
    )[0]?.certificate
  return (
    <Section title="Before it can go wrong">
      <Card>
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {config && (
            <Check
              state={seamless ? 'done' : 'new'}
              action={
                !seamless && (
                  <Button asChild size="sm">
                    <Link to="." search={{ tab: 'settings' }}>
                      Change
                    </Link>
                  </Button>
                )
              }
            >
              {seamless
                ? 'Deploys without downtime'
                : 'Away for a moment with each deployment'}
            </Check>
          )}
          {broken ? (
            <Check
              state="failed"
              action={
                <Button asChild size="sm">
                  <Link to="." search={{ tab: 'domains' }}>
                    Look
                  </Link>
                </Button>
              }
            >
              {broken.config.hostname} has a problem
            </Check>
          ) : (
            next && (
              <Check state={next.source === 'uploaded' ? 'warning' : 'done'}>
                {next.source === 'uploaded'
                  ? `Your certificate ends on ${day(next.expires!)}`
                  : `Certificate renews by itself before ${day(next.expires!)}`}
              </Check>
            )
          )}
          <Check
            state={app.memory_warning ? 'done' : 'warning'}
            action={
              canUpdate && (
                <MemoryLimitButton
                  app={app}
                  path={`${base}/memory-warning`}
                  onSaved={onSaved}
                  size="sm"
                />
              )
            }
          >
            {app.memory_warning
              ? 'Shows when it uses too much memory'
              : 'No memory warning is set'}
          </Check>
        </ul>
      </Card>
    </Section>
  )
}
function Check({
  state,
  action,
  children,
}: {
  state: State
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px]">
      <span className="flex min-w-0 flex-[1_1_160px] items-baseline gap-[9px]">
        <StateIcon state={state} />
        <span className="min-w-0 break-words">{children}</span>
      </span>
      {action}
    </li>
  )
}
