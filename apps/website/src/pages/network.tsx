import { Link } from '@tanstack/react-router'
import {
  Box,
  KeyRound,
  MoreHorizontal,
  Plus,
  ShieldCheck,
  SquareTerminal,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api, hasServer } from '../api'
import { CertificateDialog, describeCertificate } from '../certificate-dialog'
import { ErrorMessage, useLive } from '../components'
import { StateMark } from '../components/state-mark'
import { TableCard } from '../components/ui/card'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { Button } from '../components/ui/controls'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu'
import { Field, FieldLabel } from '../components/ui/field'
import { SearchSelect } from '../components/ui/search-select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table'
import { describeGate, GateDialog } from '../gate-dialog'
import {
  MeshServerForm,
  MeshServerRow,
  ShareService,
  type MeshServer,
  type MeshService,
} from '../mesh-admin'
import { AddDevice, DeviceList, type MeshDevice } from '../mesh-devices'
import { NetworkMap } from '../mesh-map'
import { Nothing, Page, Row, RowList, Section } from '../page'
import {
  describeTarget,
  TunnelForm,
  type MeshContainer,
  type Preset,
  type TunnelRow,
} from '../tunnels-admin'
import { useAction } from '../use-action'
import { useWorkspace } from '../workspace'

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
  const foundPart = useRef<HTMLDivElement>(null)
  // An address from before, when this was a tab.
  useEffect(() => {
    if (wanted === 'found' && found) foundPart.current?.scrollIntoView()
  }, [wanted, !!found])
  const discovery = useAction(() => setShowing(''))
  const [certificate, setCertificate] = useState('')
  const secured = tunnels.find((item) => item.id === certificate)
  const [login, setLogin] = useState('')
  const gated = tunnels.find((item) => item.id === login)
  return (
    <Page
      title="Public access"
      lead="What Kloud passes on from the internet to things it did not deploy, and what else runs on your servers."
      actions={
        ready && (
          <Button variant="primary" onClick={() => setAdding({})}>
            <Plus aria-hidden="true" />
            Open something
          </Button>
        )
      }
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
      <Section title="Open to the internet">
        {data && !ready && !tunnels.length && (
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
            <p className="max-w-[60ch] text-[13px] text-muted-foreground">
              Such as Jellyfin or a Minecraft server at home, or an app that PM2
              runs. People go straight to the server that runs it when it has a
              public address. For a server at home they arrive at your public
              server or at Cloudflare, so nothing has to be opened in your
              router.
            </p>
          </Nothing>
        )}
        {!!tunnels.length && (
          <TunnelTable
            tunnels={tunnels}
            nameOf={nameOf}
            busy={mesh.busy}
            onLogin={setLogin}
            onCertificate={setCertificate}
            onClose={async (tunnel) => {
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
          />
        )}
      </Section>
      {found && (
        <div ref={foundPart} className="scroll-mt-6">
          <Section
            title="Found on your servers"
            description="These run there too, but Kloud did not deploy them. It does not know if they can be reached already."
          >
            {found.containers.length + processes.length ? (
              <RowList>
                {found.containers.map((item) => (
                  <Row
                    key={`${item.connector_id}/${item.id}`}
                    icon={
                      <Box
                        className="size-4 shrink-0 self-center text-dim"
                        aria-hidden="true"
                      />
                    }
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
                          size="sm"
                          aria-label={`Open ${item.name} to the internet`}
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
                {processes.map((item) => (
                  <Row
                    key={item.id}
                    icon={
                      <SquareTerminal
                        className="size-4 shrink-0 self-center text-dim"
                        aria-hidden="true"
                      />
                    }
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
                        size="sm"
                        aria-label={`Open ${item.name} to the internet`}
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
            ) : (
              found.servers.every((server) => server.discovery) && (
                <Nothing title="Every container belongs to an app" />
              )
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
                    size="sm"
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
          </Section>
        </div>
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

const mark = (error: string | null, open: boolean, className?: string) => (
  <StateMark
    state={error ? 'failed' : open ? 'done' : 'deploying'}
    label={error ? 'Not working' : open ? 'Open' : 'Starting'}
    className={className}
  />
)

/** Everything that is open, and who can use it. */
function TunnelTable({
  tunnels,
  nameOf,
  busy,
  onLogin,
  onCertificate,
  onClose,
}: {
  tunnels: TunnelRow[]
  nameOf: (id: string) => string
  busy: boolean
  onLogin: (id: string) => void
  onCertificate: (id: string) => void
  onClose: (tunnel: TunnelRow) => void
}) {
  return (
    <TableCard>
      <Table className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead>From outside</TableHead>
            <TableHead className="w-[27%] max-sm:hidden">Goes to</TableHead>
            <TableHead className="w-[20%] max-desk:hidden">
              Who can use it
            </TableHead>
            <TableHead className="w-[120px] max-sm:hidden">State</TableHead>
            <TableHead className="w-[130px] max-sm:w-[126px]">
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {tunnels.map((tunnel) => {
            const { entry } = tunnel
            const open = tunnel.reporting && tunnel.open
            const secured = entry.kind === 'domain' && entry.https
            const access = tunnel.gate
              ? describeGate(tunnel.gate)
              : entry.kind === 'port' && entry.sources?.length
                ? `Only ${entry.sources.join(', ')}`
                : 'Anyone'
            const problem =
              tunnel.error ||
              (secured && tunnel.certificate === 'error'
                ? (tunnel.certificate_details?.error ??
                  `There is no HTTPS certificate yet. Check that the domain points to ${nameOf(tunnel.entry_connector)}.`)
                : '')
            const certificate =
              secured &&
              describeCertificate(tunnel.certificate_details, tunnel.uploaded)
            return (
              <TableRow key={tunnel.id}>
                <TableCell className="whitespace-normal">
                  <p className="font-semibold [overflow-wrap:anywhere]">
                    {entry.kind === 'port' ? (
                      `${nameOf(tunnel.entry_connector)}, port ${entry.port}`
                    ) : (
                      <a
                        href={`${entry.kind === 'domain' && !entry.https ? 'http' : 'https'}://${entry.hostname}`}
                        target="_blank"
                        rel="noreferrer"
                        className="hover:underline"
                      >
                        {entry.hostname}
                      </a>
                    )}
                  </p>
                  <p className="mt-0.5 text-[12.5px] text-muted-foreground">
                    {entry.kind === 'port' ? (
                      <>
                        {entry.protocol.toUpperCase()}
                        {tunnel.public_address && (
                          <>
                            ,{' '}
                            <code>
                              {tunnel.public_address}:{entry.port}
                            </code>
                          </>
                        )}
                      </>
                    ) : entry.kind === 'cloudflare' ? (
                      'HTTPS, through Cloudflare'
                    ) : (
                      `${entry.https ? 'HTTPS' : 'HTTP'}, on ${nameOf(tunnel.entry_connector)}`
                    )}
                  </p>
                  {certificate && (
                    <p className="mt-0.5 text-[12.5px] text-dim">
                      {certificate}
                    </p>
                  )}
                  {problem && (
                    <p className="mt-0.5 text-[12.5px] break-words text-status-danger">
                      {problem}
                    </p>
                  )}
                  <p className="mt-0.5 text-[12.5px] text-muted-foreground sm:hidden">
                    To {tunnel.name}
                  </p>
                  {mark(tunnel.error, open, 'mt-1 sm:hidden')}
                  {access !== 'Anyone' && (
                    <p className="mt-0.5 text-[12.5px] text-muted-foreground desk:hidden">
                      {access}
                    </p>
                  )}
                </TableCell>
                <TableCell className="whitespace-normal max-sm:hidden">
                  <p className="break-words">{tunnel.name}</p>
                  <p className="mt-0.5 text-[12.5px] break-words text-muted-foreground">
                    {describeTarget(tunnel.target)} on{' '}
                    {nameOf(tunnel.connector_id)}
                    {tunnel.connector_id !== tunnel.entry_connector &&
                      entry.kind !== 'cloudflare' &&
                      ', through the private network'}
                  </p>
                </TableCell>
                <TableCell className="text-[13px] whitespace-normal text-muted-foreground max-desk:hidden">
                  {access}
                </TableCell>
                <TableCell className="max-sm:hidden">
                  {mark(tunnel.error, open)}
                </TableCell>
                <TableCell className="text-right">
                  <div className="flex justify-end gap-1">
                    {secured && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`Actions for ${tunnel.name}`}
                          >
                            <MoreHorizontal aria-hidden="true" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => onLogin(tunnel.id)}>
                            <KeyRound aria-hidden="true" />
                            Login
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onSelect={() => onCertificate(tunnel.id)}
                          >
                            <ShieldCheck aria-hidden="true" />
                            Certificate
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                    <Button
                      variant="destructive"
                      size="sm"
                      disabled={busy}
                      aria-label={`Close ${tunnel.name}`}
                      onClick={() => onClose(tunnel)}
                    >
                      Close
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

/** Parts of the page that were tabs before, by the address they had. */
const networkParts = ['servers', 'shared', 'devices']
export function PrivateNetworkPage({ tab: wanted }: { tab?: string }) {
  const mesh = useMesh()
  const { data } = mesh
  const { confirm, confirmationDialog } = useConfirmation()
  const [open, setOpen] = useState<
    { kind: 'server'; id: string } | { kind: 'share' | 'device' }
  >()
  const nodes = data?.nodes ?? []
  const members = nodes.filter((node) => node.enabled)
  const joinable = nodes.filter((node) => !node.enabled && node.supported)
  const services = data?.services ?? []
  const shared = nodes.find(
    (node) => open?.kind === 'server' && node.id === open.id,
  )
  useEffect(() => {
    if (data && wanted && networkParts.includes(wanted))
      document.getElementById(`network-${wanted}`)?.scrollIntoView()
  }, [!!data, wanted])
  const close = () => setOpen(undefined)
  /** Closes the window once it worked, and keeps it open with the error. */
  const act: typeof mesh.act = async (path, method, body) => {
    const done = await mesh.act(path, method, body)
    if (done) close()
    return done
  }
  return (
    <Page
      title="Private network"
      lead="Your servers and devices, as if they were in one room. Encrypted with WireGuard, so an address on one server can lead to an app on another."
      actions={
        data && (
          <>
            {joinable.length ? (
              <Button
                onClick={() => setOpen({ kind: 'server', id: joinable[0]!.id })}
              >
                <Plus aria-hidden="true" />
                Add server
              </Button>
            ) : (
              <Button asChild>
                <Link to="/servers/add">
                  <Plus aria-hidden="true" />
                  Add server
                </Link>
              </Button>
            )}
            <Button
              variant="primary"
              disabled={!members.length}
              onClick={() => setOpen({ kind: 'device' })}
            >
              <Plus aria-hidden="true" />
              Add device
            </Button>
          </>
        )
      }
      error={mesh.error}
    >
      {confirmationDialog}
      <ErrorMessage message={open ? '' : mesh.failed} />
      {data && !nodes.length && (
        <Nothing title="Connect a server first">
          <Button asChild variant="primary">
            <Link to="/servers">Open servers</Link>
          </Button>
        </Nothing>
      )}
      {data && members.length + (data.devices?.length ?? 0) > 1 && (
        <NetworkMap members={members} devices={data.devices ?? []} />
      )}
      {!!members.length && (
        <div id="network-shared" className="scroll-mt-6">
          <Section
            title="Shared services"
            description={
              <>
                Every server and device in the network can use these. The
                internet cannot. For an app, add the Docker network{' '}
                <code>kloud-mesh</code> and connect to <code>kloud-mesh</code>{' '}
                with the port shown.
              </>
            }
            action={
              <Button size="sm" onClick={() => setOpen({ kind: 'share' })}>
                <Plus aria-hidden="true" />
                Share something
              </Button>
            }
          >
            {services.length ? (
              <SharedServices
                services={services}
                nameOf={(id) =>
                  nodes.find((node) => node.id === id)?.name ?? 'Unknown server'
                }
                busy={mesh.busy}
                onStop={async (service) => {
                  if (
                    await confirm({
                      title: `Stop sharing ${service.name}?`,
                      description:
                        'Servers and devices can no longer reach it over the private network. It keeps running.',
                      actionLabel: 'Stop sharing',
                      variant: 'destructive',
                    })
                  )
                    void mesh.act(`/mesh/services/${service.id}`, 'DELETE')
                }}
              />
            ) : (
              <Nothing title="Nothing is shared yet" />
            )}
          </Section>
        </div>
      )}
      {!!members.length && (
        <div id="network-devices" className="scroll-mt-6">
          <DeviceList
            members={members}
            devices={data?.devices ?? []}
            busy={mesh.busy}
            onRemove={async (device) => {
              if (
                await confirm({
                  title: `Remove ${device.name}?`,
                  description:
                    'It can no longer connect. To use it again, add it as a new device.',
                  actionLabel: 'Remove device',
                  variant: 'destructive',
                })
              )
                void mesh.act(`/mesh/devices/${device.id}`, 'DELETE')
            }}
          />
        </div>
      )}
      {!!nodes.length && (
        <div id="network-servers" className="scroll-mt-6">
          <Section title="Servers">
            <RowList>
              {nodes.map((node) => (
                <MeshServerRow
                  key={node.id}
                  node={node}
                  others={members.filter((item) => item.id !== node.id)}
                  onOpen={() => setOpen({ kind: 'server', id: node.id })}
                />
              ))}
            </RowList>
          </Section>
        </div>
      )}
      <Dialog open={!!shared} onOpenChange={(value) => !value && close()}>
        <DialogContent className="sm:max-w-2xl">
          <DialogTitle>
            {shared?.enabled
              ? `${shared.name} in the private network`
              : 'Add a server to the private network'}
          </DialogTitle>
          <DialogDescription>
            Servers reach each other over an encrypted connection. One that the
            others can connect to is enough.
          </DialogDescription>
          <ErrorMessage message={mesh.failed} />
          {shared && !shared.enabled && joinable.length > 1 && (
            <Field>
              <FieldLabel>Server</FieldLabel>
              <SearchSelect
                value={shared.id}
                onChange={(event) =>
                  setOpen({ kind: 'server', id: event.target.value })
                }
              >
                {joinable.map((node) => (
                  <option key={node.id} value={node.id}>
                    {node.name}
                  </option>
                ))}
              </SearchSelect>
            </Field>
          )}
          {shared && (
            <MeshServerForm
              key={shared.id}
              node={shared}
              others={members.filter((item) => item.id !== shared.id)}
              busy={mesh.busy}
              act={act}
            />
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={open?.kind === 'share'}
        onOpenChange={(value) => !value && close()}
      >
        <DialogContent className="sm:max-w-2xl">
          <DialogTitle>Share something</DialogTitle>
          <DialogDescription>
            It gets an address that only your servers and devices can open.
          </DialogDescription>
          <ErrorMessage message={mesh.failed} />
          <ShareService
            members={members}
            dashboard={
              !services.some((item) => item.target.kind === 'dashboard')
            }
            busy={mesh.busy}
            act={act}
          />
        </DialogContent>
      </Dialog>
      {open?.kind === 'device' && (
        <AddDevice members={members} onClose={close} onAdded={mesh.refresh} />
      )}
    </Page>
  )
}

const kinds: Record<MeshService['target']['kind'], string> = {
  address: 'Another device there',
  container: 'Docker container',
  server: 'Program on the server',
  dashboard: 'Kloud',
}
function SharedServices({
  services,
  nameOf,
  busy,
  onStop,
}: {
  services: MeshService[]
  nameOf: (id: string) => string
  busy: boolean
  onStop: (service: MeshService) => void
}) {
  return (
    <TableCard>
      <Table className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            <TableHead className="w-[32%] max-sm:hidden">Address</TableHead>
            <TableHead className="w-[24%] max-sm:hidden">Runs on</TableHead>
            <TableHead className="w-[130px]">
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {services.map((item) => {
            const dashboard = item.target.kind === 'dashboard'
            const address =
              dashboard && item.address ? (
                <a
                  href={`http://${item.address}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary hover:underline"
                >
                  {item.address}
                </a>
              ) : (
                (item.address ?? `kloud-mesh:${item.port}`)
              )
            return (
              <TableRow key={item.id}>
                <TableCell className="whitespace-normal">
                  <p className="font-semibold break-words">
                    {dashboard ? 'This dashboard' : item.name}
                  </p>
                  <p className="mt-0.5 text-[12.5px] text-muted-foreground">
                    {kinds[item.target.kind]}
                    <span className="sm:hidden">
                      {' '}
                      on {nameOf(item.connector_id)}
                    </span>
                  </p>
                  <p className="mt-0.5 font-mono text-[12.5px] [overflow-wrap:anywhere] sm:hidden">
                    {address}
                  </p>
                  {item.error && (
                    <p className="mt-0.5 text-[12.5px] break-words text-status-danger">
                      {item.error}
                    </p>
                  )}
                </TableCell>
                <TableCell className="font-mono text-[12.5px] [overflow-wrap:anywhere] whitespace-normal max-sm:hidden">
                  {address}
                </TableCell>
                <TableCell className="whitespace-normal max-sm:hidden">
                  {nameOf(item.connector_id)}
                  <p className="text-[12.5px] break-words text-muted-foreground">
                    {describeTarget(item.target)}
                  </p>
                </TableCell>
                <TableCell className="text-right">
                  <Button
                    size="sm"
                    disabled={busy}
                    aria-label={`Stop sharing ${item.name}`}
                    onClick={() => onStop(item)}
                  >
                    Stop sharing
                  </Button>
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </TableCard>
  )
}
