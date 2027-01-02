import { SearchSelect } from './components/ui/search-select'
import { useState, type FormEvent } from 'react'
import { Server } from 'lucide-react'
import { type MeshSharedTarget } from '@kloud/protocol/mesh'
import { StateMark, type State } from './components/state-mark'
import { Button, Input } from './components/ui/controls'
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSet,
} from './components/ui/field'
import { Form } from './components/ui/form'
import { Switch } from './components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from './components/ui/toggle-group'
import { Row } from './page'

export interface MeshServer {
  id: string
  name: string
  host: string | null
  supported: boolean
  cloudflare?: boolean
  /** Whether Kloud's NGINX runs there. */
  proxy?: boolean
  /** Where a DNS record for this server points. */
  dns_address?: string | null
  online: boolean
  suggested: string | null
  enabled: boolean
  address: string | null
  endpoint: string | null
  /** Visitors from the internet can reach it. */
  visitors?: boolean
  error: string | null
  reporting: boolean
  connected: string[]
  post_quantum: boolean
}
export interface MeshService {
  id: string
  name: string
  port: number
  address?: string
  connector_id: string
  target: MeshSharedTarget
  error: string | null
}

export type Act = (
  path: string,
  method: string,
  body?: unknown,
) => Promise<boolean>

/** What to look at when a server is in the network, but reaches nobody. */
function adviceFor(node: MeshServer, others: MeshServer[]) {
  if (!node.enabled || !node.reporting || node.connected.length) return null
  if (!others.length) return 'Add another server to the network as well.'
  const open = [node, ...others].filter((item) => item.endpoint)
  if (!open.length)
    return 'Choose one server that the others connect to. Its UDP port 51820 must be open.'
  const ports = open
    .map((item) => `${item.name} (UDP ${item.endpoint!.match(/:(\d+)$/)?.[1]})`)
    .join(', ')
  return `This can take a minute. If nothing changes, check that the firewall of your provider lets other servers in on ${ports}, and that each address belongs to the server it is filled in for.`
}

function stateOf(node: MeshServer): { state: State; label: string } {
  if (!node.supported)
    return { state: 'warning', label: 'Connector update needed' }
  if (!node.enabled) return { state: 'new', label: 'Not in the network' }
  if (node.error) return { state: 'failed', label: 'Not working' }
  if (!node.reporting)
    return { state: 'unreachable', label: 'Waiting for the server' }
  return node.connected.length
    ? { state: 'done', label: 'Connected' }
    : { state: 'deploying', label: 'No other server yet' }
}

/** One server, and the way to its settings in the network. */
export function MeshServerRow({
  node,
  others,
  onOpen,
}: {
  node: MeshServer
  /** The other servers in the network. */
  others: MeshServer[]
  onOpen: () => void
}) {
  const advice = adviceFor(node, others)
  const { state, label } = stateOf(node)
  return (
    <Row
      icon={
        <Server
          className="size-4 shrink-0 self-center text-dim"
          aria-hidden="true"
        />
      }
      title={node.name}
      detail={
        <>
          {[
            node.address,
            node.enabled &&
              (node.endpoint
                ? `others connect to it at ${node.endpoint}`
                : 'it connects to the others'),
            !!node.connected.length &&
              `connected to ${node.connected.join(', ')}`,
          ]
            .filter(Boolean)
            .join(', ')}
          {!!node.connected.length && (
            <span className="block">
              {node.post_quantum
                ? 'Protected against future quantum computers as well.'
                : 'Encrypted. Post-quantum protection starts once every connected server runs the newest connector.'}
            </span>
          )}
          {advice && <span className="block">{advice}</span>}
          {node.error && (
            <span className="block text-status-danger">{node.error}</span>
          )}
        </>
      }
    >
      <StateMark state={state} label={label} />
      {node.supported && (
        <Button
          size="sm"
          aria-label={
            node.enabled ? `Change ${node.name}` : `Add ${node.name} to network`
          }
          onClick={onOpen}
        >
          {node.enabled ? 'Change' : 'Add to network'}
        </Button>
      )}
    </Row>
  )
}

export function MeshServerForm({
  node,
  others,
  busy,
  act,
}: {
  node: MeshServer
  /** The other servers in the network. */
  others: MeshServer[]
  busy: boolean
  act: Act
}) {
  // One server that others connect to is enough, so only the first is asked to.
  const [open, setOpen] = useState(
    node.enabled
      ? !!node.endpoint
      : !!node.suggested && !others.some((item) => item.endpoint),
  )
  const [endpoint, setEndpoint] = useState(
    node.endpoint ?? node.suggested ?? '',
  )
  const [visitors, setVisitors] = useState(!!node.visitors)
  const path = `/mesh/nodes/${node.id}`
  return (
    <Form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        void act(path, 'PUT', {
          endpoint: open ? endpoint.trim() : null,
          visitors: open || visitors,
        })
      }}
    >
      <ToggleGroup
        type="single"
        spacing={2}
        aria-label={`How ${node.name} connects`}
        className="grid w-full items-stretch gap-3 sm:grid-cols-2"
        disabled={!node.supported}
        value={open ? 'open' : 'out'}
        onValueChange={(value) => value && setOpen(value === 'open')}
      >
        {(
          [
            [
              'open',
              'Other servers connect to it',
              'UDP port 51820 must be open here, also in the firewall of your provider.',
            ],
            [
              'out',
              'It connects to the others',
              'Nothing to open. One server that the others connect to is enough.',
            ],
          ] as const
        ).map(([value, title, detail]) => (
          <ToggleGroupItem
            key={value}
            value={value}
            className="h-full flex-col items-start gap-1 text-left"
          >
            <span className="font-medium">{title}</span>
            <span className="text-[13px] font-normal text-muted-foreground">
              {detail}
            </span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {open ? (
        <Field>
          <FieldLabel htmlFor={`mesh-${node.id}`}>
            Public address of {node.name}
          </FieldLabel>
          <Input
            id={`mesh-${node.id}`}
            required
            value={endpoint}
            disabled={!node.supported}
            onChange={(e) => setEndpoint(e.target.value)}
          />
          <FieldDescription>
            Its own address, not that of another server. For a port other than
            51820, add it after a colon.
          </FieldDescription>
        </Field>
      ) : (
        <Field orientation="horizontal" className="items-start">
          <Switch
            checked={visitors}
            disabled={!node.supported}
            onCheckedChange={setVisitors}
          />
          <div className="flex min-w-0 flex-col gap-1">
            <FieldLabel>Visitors can reach it from the internet</FieldLabel>
            <FieldDescription>
              Turn this on for a server with ports 80 and 443 open, so that
              visitors of its apps go straight to it. Leave it off for one at
              home, and they arrive at a server that can be reached.
            </FieldDescription>
          </div>
        </Field>
      )}
      <div className="flex gap-2">
        <Button variant="primary" disabled={busy || !node.supported}>
          {node.enabled ? 'Save' : 'Add to network'}
        </Button>
        {node.enabled && (
          <Button
            type="button"
            variant="destructive"
            disabled={busy}
            onClick={() => void act(path, 'DELETE')}
          >
            Remove from network
          </Button>
        )}
      </div>
    </Form>
  )
}

/** Kloud itself always answers at this port. */
const dashboardPort = 8080
export function ShareService({
  members,
  dashboard,
  busy,
  act,
}: {
  members: MeshServer[]
  /** Whether the dashboard can still be shared. */
  dashboard: boolean
  busy: boolean
  act: Act
}) {
  const [kind, setKind] = useState<MeshSharedTarget['kind']>('address')
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const element = e.currentTarget
    const form = new FormData(element)
    if (kind === 'dashboard') {
      await act('/mesh/services', 'POST', {
        name: 'Kloud dashboard',
        connector_id: form.get('server'),
        port: dashboardPort,
        target: { kind, port: dashboardPort },
      })
      return
    }
    const host = String(form.get('host')).trim(),
      port = Number(form.get('target_port'))
    if (
      await act('/mesh/services', 'POST', {
        name: form.get('name'),
        connector_id: form.get('server'),
        port: Number(form.get('port')),
        target:
          kind === 'address'
            ? { kind, host, port }
            : kind === 'container'
              ? { kind, container: host, port }
              : { kind, port },
      })
    )
      element.reset()
  }
  return (
    <Form onSubmit={submit}>
      <FieldSet disabled={busy} className="flex flex-col gap-4">
        <FieldGroup className="grid gap-4 md:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="mesh-kind">What to share</FieldLabel>
            <SearchSelect
              id="mesh-kind"
              value={kind}
              onChange={(e) =>
                setKind(e.target.value as MeshSharedTarget['kind'])
              }
            >
              <option value="address">Device on that server's network</option>
              <option value="container">Docker container</option>
              <option value="server">Program directly on that server</option>
              {dashboard && <option value="dashboard">This dashboard</option>}
            </SearchSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="mesh-server">
              {kind === 'dashboard' ? 'Kloud itself runs on' : 'Runs on'}
            </FieldLabel>
            <SearchSelect id="mesh-server" name="server" required>
              {members.map((node) => (
                <option key={node.id} value={node.id}>
                  {node.name}
                </option>
              ))}
            </SearchSelect>
          </Field>
          {kind !== 'dashboard' && (
            <Field>
              <FieldLabel htmlFor="mesh-name">Name</FieldLabel>
              <Input
                id="mesh-name"
                name="name"
                required
                maxLength={100}
                placeholder="Home storage"
              />
            </Field>
          )}
          {(kind === 'address' || kind === 'container') && (
            <Field>
              <FieldLabel htmlFor="mesh-host">
                {kind === 'address' ? 'Address' : 'Container name'}
              </FieldLabel>
              <Input
                id="mesh-host"
                name="host"
                required
                placeholder={kind === 'address' ? '192.168.1.20' : 'minio'}
              />
            </Field>
          )}
          {kind !== 'dashboard' && (
            <>
              <Field>
                <FieldLabel htmlFor="mesh-target-port">Service port</FieldLabel>
                <Input
                  id="mesh-target-port"
                  name="target_port"
                  type="number"
                  min={1}
                  max={65535}
                  required
                  placeholder="9000"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="mesh-port">Port in the network</FieldLabel>
                <Input
                  id="mesh-port"
                  name="port"
                  type="number"
                  min={1024}
                  max={29999}
                  required
                  placeholder="9000"
                />
              </Field>
            </>
          )}
        </FieldGroup>
        <Button variant="primary" className="self-start">
          {kind === 'dashboard' ? 'Share the dashboard' : 'Share service'}
        </Button>
      </FieldSet>
    </Form>
  )
}
