import { useState, type FormEvent } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import {
  meshName,
  type MeshSharedTarget,
  type MeshTarget,
} from '@kloud/protocol/mesh'
import { api } from './api'
import { ErrorMessage, usePolling } from './components'
import { Badge } from './components/ui/badge'
import { Button, Input, NativeSelect } from './components/ui/controls'
import { Card, CardContent, CardHeader, CardTitle } from './components/ui/card'
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSet,
} from './components/ui/field'
import { Form } from './components/ui/form'
import { DevicesCard, type MeshDevice } from './mesh-devices'
import {
  describeTarget,
  TunnelsCard,
  type MeshContainer,
  type TunnelRow,
} from './tunnels-admin'

interface MeshServer {
  id: string
  name: string
  host: string | null
  supported: boolean
  cloudflare?: boolean
  online: boolean
  suggested: string | null
  enabled: boolean
  address: string | null
  endpoint: string | null
  error: string | null
  reporting: boolean
  connected: string[]
}
interface MeshService {
  id: string
  name: string
  port: number
  address?: string
  connector_id: string
  target: MeshSharedTarget
  error: string | null
}

export function MeshAdmin() {
  const [refresh, setRefresh] = useState(0),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const { data, error: loadError } = usePolling<{
    nodes: MeshServer[]
    services: MeshService[]
    containers?: MeshContainer[]
    tunnels?: TunnelRow[]
    zones?: { id: string; name: string }[]
    devices?: MeshDevice[]
  }>('/mesh', refresh)
  async function act(path: string, method: string, body?: unknown) {
    setBusy(true)
    setError('')
    try {
      await api(path, method, body)
      setRefresh((n) => n + 1)
      return true
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to save')
      return false
    } finally {
      setBusy(false)
    }
  }
  const members = data?.nodes.filter((node) => node.enabled) ?? []
  const dashboard = data?.services.find((s) => s.target.kind === 'dashboard')
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        An encrypted WireGuard connection between your servers. Domains can then
        reach services on another server, and services such as storage at home
        can be used from everywhere without opening them to the internet.
      </p>
      <ErrorMessage message={error || loadError} />
      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>Servers</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {data && !data.nodes.length && (
            <p className="text-sm text-muted-foreground">
              Add a connector first.
            </p>
          )}
          {data?.nodes.map((node) => (
            <MeshServerRow
              key={`${node.id}:${node.enabled}:${node.endpoint}`}
              node={node}
              busy={busy}
              act={act}
            />
          ))}
        </CardContent>
      </Card>
      {data && (
        <TunnelsCard
          key={data.nodes
            .map((node) => `${node.id}${node.enabled}${node.cloudflare}`)
            .join()}
          members={members}
          servers={data.nodes.filter((node) => node.enabled || node.cloudflare)}
          zones={data.zones ?? []}
          containers={data.containers ?? []}
          tunnels={data.tunnels ?? []}
          busy={busy}
          act={act}
        />
      )}
      {data && (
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
          busy={busy}
          act={act}
          onAdded={() => setRefresh((n) => n + 1)}
        />
      )}
      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>Shared services</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">
            Every server in the network can use these. Add the Docker network{' '}
            <code>{meshName}</code> to a service and connect to{' '}
            <code>{meshName}</code> with the port shown. Backups can use{' '}
            <code>http://{meshName}:port</code> as their S3 endpoint.
          </p>
          {data?.services
            .filter((service) => service !== dashboard)
            .map((service) => (
              <div
                key={service.id}
                className="flex items-center justify-between gap-3 rounded-md border border-border p-3"
              >
                <div className="min-w-0">
                  <p className="font-medium">{service.name}</p>
                  <p className="text-sm break-all text-muted-foreground">
                    {meshName}:{service.port} to{' '}
                    {describeTarget(service.target)} on{' '}
                    {data.nodes.find((n) => n.id === service.connector_id)
                      ?.name ?? 'unknown server'}
                  </p>
                  {service.address && (
                    <p className="text-sm text-muted-foreground">
                      From your devices: {service.address}
                    </p>
                  )}
                  {service.error && (
                    <p className="text-sm text-destructive">{service.error}</p>
                  )}
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={busy}
                  aria-label={`Remove ${service.name}`}
                  onClick={() =>
                    void act(`/mesh/services/${service.id}`, 'DELETE')
                  }
                >
                  <Trash2 />
                </Button>
              </div>
            ))}
          {members.length ? (
            <ShareService members={members} busy={busy} act={act} />
          ) : (
            <p className="text-sm text-muted-foreground">
              Add a server to the network to share something from it.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

type Act = (path: string, method: string, body?: unknown) => Promise<boolean>

function MeshServerRow({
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
      className="flex flex-col gap-3 rounded-md border border-border p-3"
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

function ShareService({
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
            <NativeSelect id="mesh-server" name="server" required>
              {members.map((node) => (
                <option key={node.id} value={node.id}>
                  {node.name}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="mesh-kind">Type</FieldLabel>
            <NativeSelect
              id="mesh-kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as MeshTarget['kind'])}
            >
              <option value="address">Device on that server's network</option>
              <option value="container">Docker container</option>
              <option value="server">Program directly on that server</option>
            </NativeSelect>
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
