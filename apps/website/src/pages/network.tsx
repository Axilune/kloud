import { CertificateDialog, describeCertificate } from '../certificate-dialog'
import { describeGate, GateDialog } from '../gate-dialog'
import { SearchSelect } from '../components/ui/search-select'
import { Link } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, hasServer, type Project } from '../api'
import { ErrorMessage, useLive } from '../components'
import { StateMark } from '../components/state-mark'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { Button } from '../components/ui/controls'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../components/ui/dialog'
import { Field, FieldLabel } from '../components/ui/field'
import { DnsPage } from '../dns'
import {
  MeshServerRow,
  ShareService,
  type MeshServer,
  type MeshService,
} from '../mesh-admin'
import { DevicesCard, type MeshDevice } from '../mesh-devices'
import { activeTab, Nothing, Page, Row, RowList, Section } from '../page'
import {
  describeTarget,
  TunnelForm,
  type MeshContainer,
  type Preset,
  type TunnelRow,
} from '../tunnels-admin'
import { useAction } from '../use-action'
import { Wildcards } from './wildcards'
import { appHref, useWorkspace } from '../workspace'

interface Mesh {
  nodes: MeshServer[]
  services: MeshService[]
  containers?: MeshContainer[]
  tunnels?: TunnelRow[]
  zones?: { id: string; name: string }[]
  devices?: MeshDevice[]
}
function useMesh() {
  const [turn, setTurn] = useState(0)
  const live = useLive<Mesh>('/mesh', turn)
  const action = useAction(() => setTurn((n) => n + 1))
  return {
    ...live,
    failed: action.error,
    busy: !!action.busy,
    run: action.run,
    act: (path: string, method: string, body?: unknown) =>
      action.run('save', () => api(path, method, body)),
    refresh: () => setTurn((n) => n + 1),
  }
}

interface Found {
  servers: {
    id: string
    name: string
    discovery: boolean
    stale: boolean
    can_publish: boolean
  }[]
  containers: {
    connector_id: string
    server: string
    id: string
    name: string
    image: string
    state: string
    tunnels: string[]
    suggested_port: number | null
  }[]
}
type Start = {
  preset?: Preset
  server?: string
  container?: string
  port?: number | null
  /** It runs on the server itself, such as an app of PM2. */
  direct?: boolean
}
interface Pm2Found {
  id: string
  connector_id: string
  connector_name: string
  name: string
  present: boolean
  workers: { status: string }[]
}
export function PublicAccessPage({
  kind,
  tab: wanted,
  server: startServer,
  name: startName,
}: {
  kind?: string
  tab?: string
  server?: string
  name?: string
}) {
  const { user } = useWorkspace()
  const inventory = hasServer(user, 'inventory.manage')
  const mesh = useMesh()
  const { data } = mesh
  const { data: found, error: foundError } = useLive<Found>(
    inventory ? '/found-containers' : null,
  )
  const { data: pm2 } = useLive<Pm2Found[]>(inventory ? '/admin/pm2' : null)
  const processes = pm2?.filter((item) => item.present) ?? []
  const [adding, setAdding] = useState<Start | undefined>(
    kind
      ? {
          preset: kind === 'forward' ? 'minecraft' : 'web',
          ...(startServer
            ? { server: startServer, container: startName, direct: true }
            : {}),
        }
      : undefined,
  )
  const { confirm, confirmationDialog } = useConfirmation()
  const [showing, setShowing] = useState('')
  const tunnels = data?.tunnels ?? []
  const servers =
    data?.nodes.filter(
      (node) => node.enabled || node.supported || node.cloudflare,
    ) ?? []
  const zones = data?.zones ?? []
  const ready =
    servers.some((node) => node.enabled || node.supported) ||
    (servers.length > 0 && zones.length > 0)
  const nameOf = (id: string) =>
    data?.nodes.find((node) => node.id === id)?.name ?? 'Unknown server'
  const tabs = [
    { id: 'open', label: 'Open to the internet', count: tunnels.length },
    ...(inventory
      ? [
          {
            id: 'found',
            label: 'Found on your servers',
            count: found && found.containers.length + processes.length,
          },
        ]
      : []),
  ]
  const tab = activeTab(tabs, wanted)
  const discovery = useAction(() => setShowing(''))
  const [certificate, setCertificate] = useState('')
  const secured = tunnels.find((item) => item.id === certificate)
  const [login, setLogin] = useState('')
  const gated = tunnels.find((item) => item.id === login)
  return (
    <Page
      title="Public access"
      actions={
        ready && (
          <Button variant="primary" onClick={() => setAdding({})}>
            <Plus aria-hidden="true" />
            Open something
          </Button>
        )
      }
      tabs={tabs}
      tab={tab}
      error={mesh.error || foundError}
    >
      {confirmationDialog}
      <ErrorMessage message={discovery.error || (adding ? '' : mesh.failed)} />
      {secured?.entry.kind === 'domain' && (
        <CertificateDialog
          path={`/tunnels/${secured.id}`}
          hostname={secured.entry.hostname}
          uploaded={secured.uploaded}
          onClose={() => setCertificate('')}
          onSaved={mesh.refresh}
        />
      )}
      {gated?.entry.kind === 'domain' && (
        <GateDialog
          path={`/tunnels/${gated.id}`}
          hostname={gated.entry.hostname}
          gate={gated.gate}
          onClose={() => setLogin('')}
          onSaved={mesh.refresh}
        />
      )}
      {tab === 'open' && (
        <>
          <p className="max-w-[72ch] text-[13px] text-muted-foreground">
            For things that Kloud did not deploy, such as Jellyfin or a
            Minecraft server at home, or an app that PM2 runs. People go
            straight to the server that runs it when it has a public address.
            For a server at home they arrive at your public server or at
            Cloudflare, so nothing has to be opened in your router.
          </p>
          {data && !ready && (
            <Nothing title="Connect a server first">
              <p className="max-w-[56ch] text-[13px] text-muted-foreground">
                If one is connected already, update its connector.
              </p>
              <Button asChild variant="primary">
                <Link to="/servers">Open servers</Link>
              </Button>
            </Nothing>
          )}
          {data && ready && !tunnels.length && (
            <Nothing title="Nothing is open yet">
              <Button onClick={() => setAdding({})}>Open something</Button>
            </Nothing>
          )}
          {(
            [
              ['Websites', ['domain']],
              ['Ports', ['port']],
              ['Cloudflare Tunnels', ['cloudflare']],
            ] as const
          ).map(([title, kinds]) => {
            const rows = tunnels.filter((item) =>
              (kinds as readonly string[]).includes(item.entry.kind),
            )
            return (
              !!rows.length && (
                <Section key={title} title={title}>
                  <RowList>
                    {rows.map((tunnel) => {
                      const { entry } = tunnel
                      const address =
                        entry.kind === 'port'
                          ? `${tunnel.public_address ?? nameOf(tunnel.entry_connector)}:${entry.port}`
                          : `${entry.kind === 'domain' && !entry.https ? 'http' : 'https'}://${entry.hostname}`
                      return (
                        <Row
                          key={tunnel.id}
                          title={tunnel.name}
                          detail={
                            <>
                              <code className="text-foreground">{address}</code>
                              {entry.kind === 'port' &&
                                ` (${entry.protocol.toUpperCase()})`}
                              <span className="block">
                                {entry.kind === 'cloudflare'
                                  ? 'Cloudflare'
                                  : nameOf(tunnel.entry_connector)}{' '}
                                to {describeTarget(tunnel.target)} on{' '}
                                {nameOf(tunnel.connector_id)}
                              </span>
                              {tunnel.error && (
                                <span className="block text-status-danger">
                                  {tunnel.error}
                                </span>
                              )}
                              {entry.kind === 'domain' &&
                                entry.https &&
                                tunnel.certificate === 'error' && (
                                  <span className="block text-status-danger">
                                    {tunnel.certificate_details?.error ??
                                      `There is no HTTPS certificate yet. Check that the domain points to ${nameOf(tunnel.entry_connector)}.`}
                                  </span>
                                )}
                              {entry.kind === 'domain' && entry.https && (
                                <span className="block">
                                  {describeCertificate(
                                    tunnel.certificate_details,
                                    tunnel.uploaded,
                                  )}
                                </span>
                              )}
                              {tunnel.gate && (
                                <span className="block">
                                  {describeGate(tunnel.gate)}
                                </span>
                              )}
                            </>
                          }
                        >
                          <StateMark
                            state={
                              tunnel.error
                                ? 'failed'
                                : tunnel.reporting && tunnel.open
                                  ? 'running'
                                  : 'deploying'
                            }
                            label={
                              tunnel.error
                                ? 'Not working'
                                : tunnel.reporting && tunnel.open
                                  ? 'Open'
                                  : 'Starting'
                            }
                          />
                          {entry.kind === 'domain' && entry.https && (
                            <>
                              <Button onClick={() => setLogin(tunnel.id)}>
                                Login
                              </Button>
                              <Button onClick={() => setCertificate(tunnel.id)}>
                                Certificate
                              </Button>
                            </>
                          )}
                          <Button
                            variant="destructive"
                            disabled={mesh.busy}
                            onClick={async () => {
                              if (
                                await confirm({
                                  title: `Close ${tunnel.name}?`,
                                  description:
                                    'People can no longer reach it. The app itself keeps running.',
                                  actionLabel: 'Close it',
                                  variant: 'destructive',
                                })
                              )
                                void mesh.act(`/tunnels/${tunnel.id}`, 'DELETE')
                            }}
                          >
                            Close
                          </Button>
                        </Row>
                      )
                    })}
                  </RowList>
                </Section>
              )
            )
          })}
        </>
      )}
      {tab === 'found' && found && (
        <>
          {!!found.containers.length && (
            <RowList>
              {found.containers.map((item) => (
                <Row
                  key={`${item.connector_id}/${item.id}`}
                  title={item.name}
                  detail={`${item.image} on ${item.server}`}
                >
                  <StateMark
                    state={item.state === 'running' ? 'running' : 'stopped'}
                  />
                  {item.tunnels.length ? (
                    <span className="text-[13px] text-muted-foreground">
                      Already open
                    </span>
                  ) : (
                    servers.some((node) => node.id === item.connector_id) && (
                      <Button
                        onClick={() =>
                          setAdding({
                            server: item.connector_id,
                            container: item.name,
                            port: item.suggested_port,
                          })
                        }
                      >
                        Open to the internet
                      </Button>
                    )
                  )}
                </Row>
              ))}
            </RowList>
          )}
          {!!processes.length && (
            <Section title="Apps of PM2">
              <RowList>
                {processes.map((item) => (
                  <Row
                    key={item.id}
                    title={item.name}
                    detail={`PM2 on ${item.connector_name}`}
                  >
                    <StateMark
                      state={
                        item.workers.some((w) => w.status === 'online')
                          ? 'running'
                          : 'stopped'
                      }
                    />
                    {servers.some((node) => node.id === item.connector_id) && (
                      <Button
                        onClick={() =>
                          setAdding({
                            server: item.connector_id,
                            container: item.name,
                            direct: true,
                          })
                        }
                      >
                        Open to the internet
                      </Button>
                    )}
                  </Row>
                ))}
              </RowList>
            </Section>
          )}
          {!found.containers.length &&
            !processes.length &&
            found.servers.every((server) => server.discovery) && (
              <Nothing title="Every container belongs to an app" />
            )}
          {found.servers
            .filter((server) => !server.discovery)
            .map((server) => (
              <div
                key={server.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-dashed px-4 py-3.5"
              >
                <p className="text-[13px] text-muted-foreground">
                  {server.name} does not show containers that Kloud did not
                  deploy.
                </p>
                <Button
                  disabled={!!discovery.busy || showing === server.id}
                  onClick={() => {
                    setShowing(server.id)
                    void discovery.run('show', () =>
                      api(`/admin/connectors/${server.id}`, 'PUT', {
                        discovery: true,
                        revoked: false,
                      }),
                    )
                  }}
                >
                  Show them
                </Button>
              </div>
            ))}
        </>
      )}
      <Dialog
        open={!!adding && ready}
        onOpenChange={(open) => !open && setAdding(undefined)}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
          <DialogTitle>Open something to the internet</DialogTitle>
          <DialogDescription>
            Kloud only passes the traffic on. It does not change the app.
          </DialogDescription>
          <ErrorMessage message={mesh.failed} />
          {adding && (
            <TunnelForm
              key={JSON.stringify(adding)}
              start={adding}
              servers={servers}
              zones={zones}
              containers={data?.containers ?? []}
              busy={mesh.busy}
              open={(body, zone) =>
                void mesh.run('save', async () => {
                  const { id } = await api<{ id: string }>(
                    '/tunnels',
                    'POST',
                    body,
                  )
                  setAdding(undefined)
                  mesh.refresh()
                  if (zone)
                    await api(`/tunnels/${id}/dns`, 'POST', { zone }).catch(
                      (e: Error) => {
                        throw new Error(
                          `It was added, but its DNS record was not: ${e.message}`,
                        )
                      },
                    )
                })
              }
            />
          )}
        </DialogContent>
      </Dialog>
    </Page>
  )
}

const networkTabs = [
  { id: 'servers', label: 'Servers' },
  { id: 'devices', label: 'Your devices' },
  { id: 'shared', label: 'Shared services' },
]
export function PrivateNetworkPage({ tab: wanted }: { tab?: string }) {
  const mesh = useMesh()
  const { data } = mesh
  const tab = activeTab(networkTabs, wanted)
  const members = data?.nodes.filter((node) => node.enabled) ?? []
  const dashboard = data?.services.find(
    (item) => item.target.kind === 'dashboard',
  )
  return (
    <Page
      title="Private network"
      tabs={networkTabs}
      tab={tab}
      error={mesh.error}
    >
      <ErrorMessage message={mesh.failed} />
      {tab === 'servers' && (
        <>
          <p className="max-w-[72ch] text-[13px] text-muted-foreground">
            An encrypted WireGuard connection between your servers. An address
            on one server can then lead to an app on another, and storage at
            home can keep the backups of a server in the cloud.
          </p>
          {data && !data.nodes.length && (
            <Nothing title="Connect a server first">
              <Button asChild variant="primary">
                <Link to="/servers">Open servers</Link>
              </Button>
            </Nothing>
          )}
          {data?.nodes.map((node) => (
            <MeshServerRow
              key={`${node.id}:${node.enabled}:${node.endpoint}:${node.visitors}`}
              node={node}
              others={members.filter((item) => item.id !== node.id)}
              busy={mesh.busy}
              act={mesh.act}
            />
          ))}
        </>
      )}
      {tab === 'devices' && data && (
        <DevicesCard
          members={members}
          devices={data.devices ?? []}
          dashboard={
            dashboard && {
              id: dashboard.id,
              address: dashboard.address ?? '',
              error: dashboard.error,
            }
          }
          busy={mesh.busy}
          act={mesh.act}
          onAdded={mesh.refresh}
        />
      )}
      {tab === 'shared' && data && (
        <SharedServices mesh={data} members={members} {...mesh} />
      )}
    </Page>
  )
}
function SharedServices({
  mesh,
  members,
  busy,
  act,
}: {
  mesh: Mesh
  members: MeshServer[]
  busy: boolean
  act: ReturnType<typeof useMesh>['act']
}) {
  const shared = mesh.services.filter(
    (item) => item.target.kind !== 'dashboard',
  )
  return (
    <>
      <p className="max-w-[72ch] text-[13px] text-muted-foreground">
        Every server in the network can use these. Add the Docker network{' '}
        <code>kloud-mesh</code> to an app and connect to <code>kloud-mesh</code>{' '}
        with the port shown.
      </p>
      {!!shared.length && (
        <RowList>
          {shared.map((item) => (
            <Row
              key={item.id}
              title={item.name}
              detail={
                <>
                  <code>kloud-mesh:{item.port}</code> to{' '}
                  {describeTarget(item.target)} on{' '}
                  {mesh.nodes.find((node) => node.id === item.connector_id)
                    ?.name ?? 'an unknown server'}
                  {item.address && (
                    <span className="block">
                      From your devices: <code>{item.address}</code>
                    </span>
                  )}
                  {item.error && (
                    <span className="block text-status-danger">
                      {item.error}
                    </span>
                  )}
                </>
              }
            >
              <Button
                variant="destructive"
                disabled={busy}
                onClick={() => void act(`/mesh/services/${item.id}`, 'DELETE')}
              >
                Stop sharing
              </Button>
            </Row>
          ))}
        </RowList>
      )}
      {members.length ? (
        <Section title="Share something">
          <ShareService members={members} busy={busy} act={act} />
        </Section>
      ) : (
        <Nothing title="Add a server to the network first" />
      )}
    </>
  )
}

export function DomainsPage({
  tab: wanted,
  project: wantedProject,
}: {
  tab?: string
  project?: string
}) {
  const { apps, projects, user } = useWorkspace()
  const [chosen, setChosen] = useState(wantedProject ?? '')
  useEffect(() => setChosen(wantedProject ?? ''), [wantedProject])
  const tabs = [
    { id: 'addresses', label: 'Addresses' },
    ...(projects.length ? [{ id: 'records', label: 'DNS records' }] : []),
    ...(hasServer(user, 'dns.manage')
      ? [{ id: 'wildcards', label: 'Wildcard domains' }]
      : []),
  ]
  const tab = activeTab(tabs, wanted)
  const rows = apps.flatMap((app) =>
    app.addresses
      .filter((item) => item.url)
      .map((item) => ({ app, label: item.label, url: item.url! })),
  )
  const project =
    projects.find((item) => item.slug === chosen)?.slug ?? projects[0]?.slug
  return (
    <Page title="Domains" tabs={tabs} tab={tab}>
      {tab === 'addresses' &&
        (rows.length ? (
          <RowList>
            {rows.map(({ app, label, url }) => (
              <Row
                key={`${app.project}/${app.slug}/${url}`}
                title={
                  <a
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    className="hover:underline"
                  >
                    {label}
                  </a>
                }
                detail={`Leads to ${app.name}`}
              >
                <StateMark state={app.state} />
                <Button asChild>
                  <Link
                    to={appHref(app)}
                    search={app.type === 'service' ? { tab: 'domains' } : {}}
                  >
                    Change
                  </Link>
                </Button>
              </Row>
            ))}
          </RowList>
        ) : (
          <Nothing title="No addresses yet">
            <p className="max-w-[56ch] text-[13px] text-muted-foreground">
              Open an app and choose Domains to give it one.
            </p>
            <Button asChild>
              <Link to="/apps">Open apps</Link>
            </Button>
          </Nothing>
        ))}
      {tab === 'wildcards' && <Wildcards />}
      {tab === 'records' && project && (
        <>
          {projects.length > 1 && (
            <Field className="max-w-sm">
              <FieldLabel>Domains of</FieldLabel>
              <SearchSelect
                value={project}
                onChange={(event) => setChosen(event.target.value)}
              >
                {projects.map((item) => (
                  <option key={item.slug} value={item.slug}>
                    {item.name}
                  </option>
                ))}
              </SearchSelect>
            </Field>
          )}
          <DnsPage
            key={project}
            user={user}
            projects={projects as unknown as Project[]}
            project={project}
          />
        </>
      )}
    </Page>
  )
}
