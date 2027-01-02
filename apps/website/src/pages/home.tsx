import type { Deployment } from '../deployments'
import { Link } from '@tanstack/react-router'
import {
  Database,
  Globe,
  LayoutGrid,
  Network,
  Plus,
  RotateCw,
  Server,
  type LucideIcon,
} from 'lucide-react'
import type { ReactNode } from 'react'
import { api, canBrowseConnectors, hasServer, type Connector } from '../api'
import { ErrorMessage, useLive } from '../components'
import { CopyButton } from '../components/copy-button'
import { StateIcon, StateMark } from '../components/state-mark'
import { Button } from '../components/ui/controls'
import { Nothing, Page, Row, RowList, Section } from '../page'
import { useAction } from '../use-action'
import {
  appHref,
  attentionOf,
  operateApp,
  ownSpace,
  useWorkspace,
  type AppRow,
  type AttentionItem,
} from '../workspace'
import { DeploymentTable } from './deployments'
import { connectionString, type Credentials } from './database-connect'
import { SpaceUsage, type SpaceRow } from './space-usage'
import { cn } from '@/lib/utils'

export function NewButton() {
  const { space, list, projects } = useWorkspace()
  const allowed =
    space !== ownSpace ||
    list?.can_create_project ||
    projects.some((project) => project.can_create)
  return allowed ? (
    <Button asChild variant="primary">
      <Link to="/apps/new">
        <Plus aria-hidden="true" />
        New
      </Link>
    </Button>
  ) : null
}

export function HomePage() {
  const workspace = useWorkspace()
  const { user, space, apps, list, error } = workspace
  const attention = attentionOf(workspace, space)
  const own = space === ownSpace
  const servers = (own || !!user.servers?.length) && canBrowseConnectors(user)
  const mesh = own && hasServer(user, 'connectors.manage')
  const { data: connectors } = useLive<Connector[]>(
    servers ? '/connectors' : null,
  )
  const { data: network } = useLive<{
    nodes: { enabled: boolean }[]
    devices?: unknown[]
  }>(mesh ? '/mesh' : null)
  const { data: activity } = useLive<{ deployments: Deployment[] }>(
    `/deployments?space=${space}&limit=30`,
  )
  const { data: spaces } = useLive<{ spaces: SpaceRow[] }>(
    own ? null : '/spaces',
  )
  const mine = spaces?.spaces.find((item) => item.id === space)
  const count = (state: string) =>
    apps.filter((app) => app.state === state).length
  const failed = count('failed') + count('unreachable')
  const offline =
    connectors?.filter((server) => !server.revoked && server.stale) ?? []
  const online = connectors?.filter((s) => !s.revoked && !s.stale) ?? []
  const databases = apps.filter((app) => app.type === 'database')
  const addresses = apps.flatMap((app) => app.addresses.filter((a) => a.url))
  const about = (view: string) =>
    attention.filter((item) =>
      item.fixes.some((fix) => fix.open?.view === view),
    ).length
  const members =
    (network?.nodes.filter((node) => node.enabled).length ?? 0) +
    (network?.devices?.length ?? 0)
  const latest = activity?.deployments ?? []
  const recent = [
    ...new Set(latest.map((row) => `${row.project}/${row.service}`)),
  ]
    .map((key) => apps.find((app) => `${app.project}/${app.slug}` === key))
    .filter((app) => app !== undefined)
  const jump = [...new Set([...recent, ...apps])].slice(0, 6)
  return (
    <Page title="Home" actions={<NewButton />} error={error}>
      {mine && (
        <Section title="Your share">
          <SpaceUsage space={mine} />
        </Section>
      )}
      <div className="flex flex-wrap gap-2.5">
        <Tile
          to="/apps"
          icon={LayoutGrid}
          title="Apps"
          bad={failed > 0}
          detail={
            !apps.length
              ? 'None yet'
              : [failed && `${failed} failed`, `${count('running')} running`]
                  .filter(Boolean)
                  .join(', ')
          }
        />
        {servers && (
          <Tile
            to="/servers"
            icon={Server}
            title="Servers"
            bad={offline.length > 0}
            detail={
              !connectors
                ? ''
                : offline.length
                  ? `${offline.length} offline, ${online.length} online`
                  : !online.length
                    ? 'None connected'
                    : online.length === 1
                      ? 'Online'
                      : `All ${online.length} online`
            }
          />
        )}
        <Tile
          to="/domains"
          icon={Globe}
          title="Domains"
          bad={about('domains') > 0}
          detail={
            about('domains')
              ? `${about('domains')} with a problem`
              : addresses.length
                ? `${addresses.length} in use`
                : 'None yet'
          }
        />
        {!!databases.length && (
          <Tile
            to="/backups"
            icon={Database}
            title="Backups"
            bad={about('backups') > 0}
            detail={
              about('backups')
                ? `${about('backups')} need attention`
                : 'All in order'
            }
          />
        )}
        {mesh && (
          <Tile
            to="/private-network"
            icon={Network}
            title="Private network"
            detail={members ? `${members} connected` : 'Not set up'}
          />
        )}
      </div>
      {(!!attention.length || !user.email) && (
        <Section title="Needs you">
          <RowList>
            {!user.email && (
              <Row
                title="Add your email address"
                detail="Usernames are going away. With an email address you can sign in and get invitations."
              >
                <Button asChild>
                  <Link to="/account/security">Add it</Link>
                </Button>
              </Row>
            )}
            {attention.map((item) => (
              <AttentionRow key={item.id} item={item} />
            ))}
          </RowList>
        </Section>
      )}
      {list && !apps.length && (
        <Nothing title="Nothing is running here yet">
          <p className="max-w-[52ch] text-[13px] text-muted-foreground">
            {servers && connectors && !online.length
              ? 'Connect a server first. Your apps run on it.'
              : 'Paste a repository link, upload a site or start a database.'}
          </p>
          {servers && connectors && !online.length ? (
            <Button asChild variant="primary">
              <Link to="/servers">Connect a server</Link>
            </Button>
          ) : (
            <NewButton />
          )}
        </Nothing>
      )}
      {!!jump.length && (
        <Section title="Jump back in">
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(230px,100%),1fr))] gap-2.5">
            {jump.map((app) => (
              <JumpCard
                key={`${app.type}/${app.project}/${app.slug}`}
                app={app}
              />
            ))}
          </div>
        </Section>
      )}
      {!!latest.length && (
        <Section
          title="Latest deployments"
          action={
            <Button asChild variant="link" className="text-[13px]">
              <Link to="/deployments">All deployments</Link>
            </Button>
          }
        >
          <DeploymentTable rows={latest.slice(0, 5)} />
        </Section>
      )}
    </Page>
  )
}

function Tile({
  to,
  icon: TileIcon,
  title,
  detail,
  bad,
}: {
  to: string
  icon: LucideIcon
  title: string
  detail: ReactNode
  bad?: boolean
}) {
  return (
    <Link
      to={to}
      className="flex flex-[1_1_170px] items-center gap-3 rounded-lg border border-border bg-card px-3.5 py-3 hover:bg-hover"
    >
      <TileIcon
        className="size-[19px] shrink-0 text-muted-foreground"
        aria-hidden="true"
      />
      <span className="min-w-0">
        <span className="block font-semibold">{title}</span>
        <span
          className={cn(
            'block min-h-[1.45em] text-[13px]',
            bad ? 'text-status-danger' : 'text-muted-foreground',
          )}
        >
          {detail}
        </span>
      </span>
    </Link>
  )
}

const views: Record<string, string | undefined> = {
  log: 'deployments',
  output: 'logs',
  domains: 'domains',
  source: 'settings',
  backups: 'backups',
  connect: 'connect',
}
export function AttentionRow({ item }: { item: AttentionItem }) {
  const { refresh, apps } = useWorkspace()
  const { busy, error, run } = useAction(refresh)
  return (
    <>
      <Row
        icon={
          <StateIcon state={item.level === 'problem' ? 'failed' : 'warning'} />
        }
        title={item.title}
        detail={
          <>
            {item.detail}
            {error && (
              <span role="alert" className="mt-1 block text-status-danger">
                {error}
              </span>
            )}
          </>
        }
      >
        {item.fixes.map((fix, index) => {
          const variant = index ? 'ghost' : 'secondary'
          if (fix.request) {
            const { method, path, body, keyed } = fix.request
            return (
              <Button
                key={fix.label}
                variant={variant}
                disabled={!!busy}
                onClick={() =>
                  void run(fix.label, () =>
                    api(
                      path,
                      method,
                      keyed
                        ? { ...body, request_key: crypto.randomUUID() }
                        : body,
                    ),
                  )
                }
              >
                {busy === fix.label ? 'Working…' : fix.label}
              </Button>
            )
          }
          const target = fix.open!
          // The database is named by its slug here, its page by its id.
          const database =
            target.app?.type === 'database'
              ? apps.find(
                  (app) =>
                    app.type === 'database' &&
                    app.project === target.app!.project &&
                    app.slug === target.app!.slug,
                )
              : undefined
          const to = target.deployment
            ? `/deployments/${target.deployment}`
            : target.kloud
              ? '/backups'
              : target.wildcards
                ? '/domains'
                : target.updates
                  ? '/manage'
                  : target.server
                    ? `/servers/${target.server}`
                    : target.app?.type === 'service'
                      ? appHref(target.app)
                      : target.app
                        ? database
                          ? appHref(database)
                          : '/backups'
                        : target.view === 'domains'
                          ? '/domains'
                          : '/servers'
          return (
            <Button key={fix.label} asChild variant={variant}>
              <Link
                to={to}
                search={
                  target.kloud
                    ? { tab: 'kloud' }
                    : target.wildcards
                      ? { tab: 'wildcards' }
                      : target.updates
                        ? { tab: 'updates' }
                        : target.server && target.view === 'storage'
                          ? { tab: 'storage' }
                          : (target.app?.type === 'service' || database) &&
                              target.view
                            ? { tab: views[target.view] }
                            : {}
                }
              >
                {fix.label}
              </Link>
            </Button>
          )
        })}
      </Row>
    </>
  )
}

function JumpCard({ app }: { app: AppRow }) {
  const { refresh, list } = useWorkspace()
  const { busy, error, setError, run } = useAction(refresh)
  const project = list?.projects.find((item) => item.slug === app.project)
  const address = app.addresses.find((item) => item.url)
  return (
    <div className="rounded-lg border border-border bg-card py-1.5 pr-2 pl-4">
      <div className="flex items-center gap-1.5">
        <Link to={appHref(app)} className="min-w-0 flex-1 py-2">
          <span className="block truncate font-semibold">{app.name}</span>
          <span className="mt-0.5 flex flex-wrap gap-x-2.5 text-[13px] text-muted-foreground">
            <StateMark state={app.state} />
            {project && !project.standalone ? project.name : app.kind}
          </span>
        </Link>
        {app.type === 'database' ? (
          <CopyButton
            label="Copy connection string"
            onError={setError}
            text={async () =>
              connectionString(
                await api<Credentials>(
                  `/projects/${app.project}/databases/${app.id}/credentials`,
                ),
              )
            }
          />
        ) : address ? (
          <Button asChild variant="ghost" size="icon">
            <a
              href={address.url!}
              target="_blank"
              rel="noreferrer"
              title={`Open ${address.label}`}
              aria-label={`Open ${address.label}`}
            >
              <Globe aria-hidden="true" />
            </a>
          </Button>
        ) : app.state === 'running' && app.can_deploy ? (
          <Button
            variant="ghost"
            size="icon"
            title={`Restart ${app.name}`}
            aria-label={`Restart ${app.name}`}
            disabled={!!busy}
            onClick={() =>
              void run('restart', () => operateApp(app.project, app, 'restart'))
            }
          >
            <RotateCw aria-hidden="true" />
          </Button>
        ) : null}
      </div>
      <ErrorMessage message={error} />
    </div>
  )
}
