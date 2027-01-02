import { SearchSelect } from './components/ui/search-select'
import { useState, type FormEvent } from 'react'
import { Plus } from 'lucide-react'
import { type MeshSharedTarget, type MeshTarget } from '@kloud/protocol/mesh'
import { Badge } from './components/ui/badge'
import { Button, Input } from './components/ui/controls'
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSet,
} from './components/ui/field'
import { Form } from './components/ui/form'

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

export function MeshServerRow({
  node,
  busy,
  act,
}: {
  node: MeshServer
  busy: boolean
  act: Act
}) {
  const [endpoint, setEndpoint] = useState(
    node.enabled ? (node.endpoint ?? '') : (node.suggested ?? ''),
  )
  const path = `/mesh/nodes/${node.id}`
  const state = !node.supported
    ? 'Connector update needed'
    : !node.enabled
      ? 'Not in the network'
      : !node.reporting
        ? 'Waiting for the server'
        : node.connected.length
          ? `Connected to ${node.connected.join(', ')}`
          : 'No other server connected yet'
  return (
    <Form
      className="flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-4"
      onSubmit={(e) => {
        e.preventDefault()
        void act(path, 'PUT', { endpoint: endpoint.trim() || null })
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">
          {node.name}
          {node.address && (
            <span className="ml-2 text-sm font-normal text-muted-foreground">
              {node.address}
            </span>
          )}
        </p>
        <Badge variant="outline">{state}</Badge>
      </div>
      {!!node.connected.length && (
        <p className="text-[13px] text-muted-foreground">
          {node.post_quantum
            ? 'Protected against future quantum computers as well.'
            : 'Encrypted. Post-quantum protection starts once every connected server runs the newest connector.'}
        </p>
      )}
      {node.error && <p className="text-sm text-destructive">{node.error}</p>}
      <Field>
        <FieldLabel htmlFor={`mesh-${node.id}`}>
          Public address (optional)
        </FieldLabel>
        <Input
          id={`mesh-${node.id}`}
          value={endpoint}
          disabled={!node.supported}
          onChange={(e) => setEndpoint(e.target.value)}
          placeholder="Empty when behind a home router"
        />
        <FieldDescription>
          Fill this in only if other servers can reach this one directly. It
          opens UDP port 51820, or the port you add after a colon, which your
          provider's firewall must allow. At least one server needs it.
        </FieldDescription>
      </Field>
      <div className="flex gap-2">
        <Button disabled={busy || !node.supported}>
          {node.enabled ? 'Save address' : 'Add to network'}
        </Button>
        {node.enabled && (
          <Button
            type="button"
            variant="outline"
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

export function ShareService({
  members,
  busy,
  act,
}: {
  members: MeshServer[]
  busy: boolean
  act: Act
}) {
  const [kind, setKind] = useState<MeshTarget['kind']>('address')
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const element = e.currentTarget
    const form = new FormData(element)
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
            <FieldLabel htmlFor="mesh-name">Name</FieldLabel>
            <Input
              id="mesh-name"
              name="name"
              required
              maxLength={100}
              placeholder="Home storage"
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="mesh-server">Runs on</FieldLabel>
            <SearchSelect id="mesh-server" name="server" required>
              {members.map((node) => (
                <option key={node.id} value={node.id}>
                  {node.name}
                </option>
              ))}
            </SearchSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="mesh-kind">Type</FieldLabel>
            <SearchSelect
              id="mesh-kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as MeshTarget['kind'])}
            >
              <option value="address">Device on that server's network</option>
              <option value="container">Docker container</option>
              <option value="server">Program directly on that server</option>
            </SearchSelect>
          </Field>
          {kind !== 'server' && (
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
        </FieldGroup>
        <Button>
          <Plus data-icon="inline-start" />
          Share service
        </Button>
      </FieldSet>
    </Form>
  )
}
