import { useState, type FormEvent } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import type { MeshSharedTarget, MeshTarget } from '@kloud/protocol/mesh'
import type { Tunnel } from '@kloud/protocol/tunnels'
import { matchingZone } from './cloudflare-links'
import { Badge } from './components/ui/badge'
import { Button, Checkbox, Input, NativeSelect } from './components/ui/controls'
import { Card, CardContent, CardHeader, CardTitle } from './components/ui/card'
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSet,
} from './components/ui/field'
import { Form } from './components/ui/form'
import { ErrorMessage } from './components'

export interface TunnelRow extends Tunnel {
  id: string
  public_address: string | null
  error: string | null
  reporting: boolean
  open: boolean
  certificate: 'ready' | 'pending' | 'error' | null
}
export interface MeshContainer {
  connector_id: string
  name: string
  image: string | null
}
interface Member {
  id: string
  name: string
  endpoint: string | null
  enabled?: boolean
  cloudflare?: boolean
}
interface Zone {
  id: string
  name: string
}
const throughCloudflare = 'cloudflare'

const presets = {
  web: { label: 'Website or web app', entry: 'domain', port: '' },
  jellyfin: { label: 'Jellyfin', entry: 'domain', port: '8096' },
  minecraft: { label: 'Minecraft (Java)', entry: 'tcp', port: '25565' },
  bedrock: { label: 'Minecraft (Bedrock)', entry: 'udp', port: '19132' },
  tcp: { label: 'Other TCP port', entry: 'tcp', port: '' },
  udp: { label: 'Other UDP port', entry: 'udp', port: '' },
} as const
type Preset = keyof typeof presets

export function describeTarget(target: MeshSharedTarget) {
  return target.kind === 'address'
    ? `${target.host}:${target.port}`
    : target.kind === 'container'
      ? `${target.container}:${target.port}`
      : `port ${target.port}`
}

export function TunnelsCard({
  members,
  servers,
  zones,
  containers,
  tunnels,
  busy,
  act,
}: {
  members: Member[]
  // Also servers outside the network, which Cloudflare can still reach.
  servers: Member[]
  zones: Zone[]
  containers: MeshContainer[]
  tunnels: TunnelRow[]
  busy: boolean
  act: (path: string, method: string, body?: unknown) => Promise<boolean>
}) {
  const nameOf = (id: string) =>
    servers.find((member) => member.id === id)?.name ?? 'unknown server'
  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2>Tunnels</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          Open something that Kloud did not deploy to the internet, such as
          Jellyfin or a Minecraft server at home. Visitors connect to your
          public server or to Cloudflare, and nothing has to be opened on your
          home router. Kloud does not change the service.
        </p>
        {tunnels.map((tunnel) => {
          const { entry } = tunnel
          const address =
            entry.kind === 'domain'
              ? `${entry.https ? 'https' : 'http'}://${entry.hostname}`
              : entry.kind === 'cloudflare'
                ? `https://${entry.hostname}`
                : `${tunnel.public_address ?? nameOf(tunnel.entry_connector)}:${entry.port}`
          return (
            <div
              key={tunnel.id}
              className="flex items-center justify-between gap-3 rounded-md border border-border p-3"
            >
              <div className="min-w-0">
                <p className="font-medium">
                  {tunnel.name}
                  <Badge variant="outline" className="ml-2">
                    {tunnel.error
                      ? 'Error'
                      : tunnel.reporting && tunnel.open
                        ? 'Open'
                        : 'Starting'}
                  </Badge>
                </p>
                <p className="text-sm break-all">
                  {address}
                  {entry.kind === 'port' &&
                    ` (${entry.protocol.toUpperCase()})`}
                </p>
                <p className="text-sm break-all text-muted-foreground">
                  From{' '}
                  {entry.kind === 'cloudflare'
                    ? 'Cloudflare'
                    : nameOf(tunnel.entry_connector)}{' '}
                  to {describeTarget(tunnel.target)} on{' '}
                  {nameOf(tunnel.connector_id)}
                </p>
                {tunnel.error && (
                  <p className="text-sm text-destructive">{tunnel.error}</p>
                )}
                {entry.kind === 'domain' &&
                  entry.https &&
                  tunnel.certificate === 'error' && (
                    <p className="text-sm text-destructive">
                      No HTTPS certificate yet. Check that the domain points to{' '}
                      {nameOf(tunnel.entry_connector)}. Kloud tries again every
                      15 minutes.
                    </p>
                  )}
              </div>
              <Button
                variant="ghost"
                size="icon"
                disabled={busy}
                aria-label={`Remove tunnel ${tunnel.name}`}
                onClick={() => void act(`/tunnels/${tunnel.id}`, 'DELETE')}
              >
                <Trash2 />
              </Button>
            </div>
          )
        })}
        {members.length || (servers.length && zones.length) ? (
          <TunnelForm
            members={members}
            servers={servers}
            zones={zones}
            containers={containers}
            busy={busy}
            act={act}
          />
        ) : (
          <p className="text-sm text-muted-foreground">
            Add your public server and the server that runs the service to the
            network first, or connect Cloudflare under DNS providers.
          </p>
        )}
      </CardContent>
    </Card>
  )
}

function TunnelForm({
  members,
  servers,
  zones,
  containers,
  busy,
  act,
}: {
  members: Member[]
  servers: Member[]
  zones: Zone[]
  containers: MeshContainer[]
  busy: boolean
  act: (path: string, method: string, body?: unknown) => Promise<boolean>
}) {
  const open = members.find((member) => member.endpoint)
  const [preset, setPreset] = useState<Preset>('web'),
    [name, setName] = useState(''),
    [runsOn, setRunsOn] = useState(
      (members.find((member) => !member.endpoint) ?? members[0] ?? servers[0]!)
        .id,
    ),
    [entryServer, setEntryServer] = useState(
      (open ?? members[0])?.id ?? throughCloudflare,
    ),
    [error, setError] = useState(''),
    [kind, setKind] = useState<MeshTarget['kind']>('container'),
    [port, setPort] = useState(''),
    [publicPort, setPublicPort] = useState(''),
    [https, setHttps] = useState(true),
    [proxyProtocol, setProxyProtocol] = useState(false)
  const { entry } = presets[preset]
  const server = servers.find((member) => member.id === runsOn)
  const entries = server?.enabled === false ? [] : members
  const cloudflare =
    entry === 'domain' && !!server?.cloudflare && zones.length > 0
  const visitors =
    entryServer === throughCloudflare
      ? cloudflare
        ? throughCloudflare
        : (entries[0]?.id ?? '')
      : entries.length
        ? entryServer
        : cloudflare
          ? throughCloudflare
          : ''
  const available = containers.filter((item) => item.connector_id === runsOn)
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const element = e.currentTarget
    const form = new FormData(element)
    const text = (key: string) => String(form.get(key) ?? '').trim()
    const target =
      kind === 'server'
        ? { kind, port: Number(port) }
        : kind === 'container'
          ? { kind, container: text('host'), port: Number(port) }
          : { kind, host: text('host'), port: Number(port) }
    setError('')
    const hostname = text('hostname').toLowerCase(),
      zone = matchingZone(zones, hostname)
    if (visitors === throughCloudflare && !zone)
      return setError(
        `Use a name in one of your Cloudflare domains: ${zones.map((z) => z.name).join(', ')}`,
      )
    if (
      await act('/tunnels', 'POST', {
        name,
        connector_id: runsOn,
        entry_connector: visitors === throughCloudflare ? runsOn : visitors,
        target,
        entry:
          visitors === throughCloudflare
            ? { kind: 'cloudflare', hostname, zone: zone!.id }
            : entry === 'domain'
              ? { kind: 'domain', hostname, https }
              : {
                  kind: 'port',
                  protocol: entry,
                  port: Number(publicPort),
                  proxy_protocol: entry === 'tcp' && proxyProtocol,
                },
      })
    ) {
      element.reset()
      setName('')
    }
  }
  return (
    <Form onSubmit={submit}>
      <FieldSet disabled={busy} className="flex flex-col gap-4">
        <FieldGroup className="grid gap-4 md:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="tunnel-preset">What to open</FieldLabel>
            <NativeSelect
              id="tunnel-preset"
              value={preset}
              onChange={(e) => {
                const next = e.target.value as Preset
                setPreset(next)
                setPort(presets[next].port)
                setPublicPort(presets[next].port)
                setProxyProtocol(false)
                if (!['web', 'tcp', 'udp'].includes(next))
                  setName(presets[next].label)
              }}
            >
              {Object.entries(presets).map(([key, { label }]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="tunnel-name">Tunnel name</FieldLabel>
            <Input
              id="tunnel-name"
              required
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="tunnel-server">It runs on</FieldLabel>
            <NativeSelect
              id="tunnel-server"
              value={runsOn}
              onChange={(e) => setRunsOn(e.target.value)}
            >
              {servers.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="tunnel-kind">How it runs there</FieldLabel>
            <NativeSelect
              id="tunnel-kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as MeshTarget['kind'])}
            >
              <option value="container">In a Docker container</option>
              <option value="server">Directly on that server</option>
              <option value="address">
                On another device in that server's network
              </option>
            </NativeSelect>
          </Field>
          {kind !== 'server' && (
            <Field>
              <FieldLabel htmlFor="tunnel-host">
                {kind === 'container' ? 'Container' : 'Device address'}
              </FieldLabel>
              {kind === 'container' && available.length ? (
                <NativeSelect id="tunnel-host" name="host" required>
                  {available.map((item) => (
                    <option key={item.name} value={item.name}>
                      {item.name}
                      {item.image ? ` (${item.image})` : ''}
                    </option>
                  ))}
                </NativeSelect>
              ) : (
                <Input
                  key={kind}
                  id="tunnel-host"
                  name="host"
                  required
                  placeholder={
                    kind === 'container' ? 'jellyfin' : '192.168.1.20'
                  }
                />
              )}
            </Field>
          )}
          <Field>
            <FieldLabel htmlFor="tunnel-port">
              {kind === 'container' ? 'Port inside the container' : 'Its port'}
            </FieldLabel>
            <Input
              id="tunnel-port"
              type="number"
              min={1}
              max={65535}
              required
              value={port}
              onChange={(e) => setPort(e.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="tunnel-entry">Visitors connect to</FieldLabel>
            <NativeSelect
              id="tunnel-entry"
              value={visitors}
              required
              onChange={(e) => setEntryServer(e.target.value)}
            >
              {entries.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name}
                </option>
              ))}
              {cloudflare && (
                <option value={throughCloudflare}>
                  Cloudflare Tunnel (no open ports)
                </option>
              )}
            </NativeSelect>
            {!visitors && (
              <FieldDescription>
                Add this server to the network first. Cloudflare can only be
                used for websites.
              </FieldDescription>
            )}
          </Field>
          {entry === 'domain' ? (
            <Field>
              <FieldLabel htmlFor="tunnel-hostname">Domain</FieldLabel>
              <Input
                id="tunnel-hostname"
                name="hostname"
                required
                placeholder="media.example.com"
              />
              <FieldDescription>
                {visitors === throughCloudflare
                  ? 'Kloud creates the DNS record. Cloudflare provides HTTPS.'
                  : 'Point its DNS record at that server first.'}
              </FieldDescription>
            </Field>
          ) : (
            <Field>
              <FieldLabel htmlFor="tunnel-public-port">Public port</FieldLabel>
              <Input
                id="tunnel-public-port"
                type="number"
                min={1024}
                max={65535}
                required
                value={publicPort}
                onChange={(e) => setPublicPort(e.target.value)}
              />
              <FieldDescription>
                Allow this {entry.toUpperCase()} port in that server's firewall.
                Anyone on the internet can then reach it.
              </FieldDescription>
            </Field>
          )}
        </FieldGroup>
        {entry === 'domain' && visitors !== throughCloudflare && (
          <Field orientation="horizontal">
            <Checkbox
              id="tunnel-https"
              checked={https}
              onCheckedChange={(value) => setHttps(value === true)}
            />
            <FieldLabel htmlFor="tunnel-https">
              Use HTTPS with a free certificate
            </FieldLabel>
          </Field>
        )}
        {entry === 'tcp' && (
          <Field orientation="horizontal">
            <Checkbox
              id="tunnel-proxy"
              checked={proxyProtocol}
              onCheckedChange={(value) => setProxyProtocol(value === true)}
            />
            <div>
              <FieldLabel htmlFor="tunnel-proxy">
                Send visitor addresses (PROXY protocol)
              </FieldLabel>
              <FieldDescription>
                Without it the service sees every visitor under one address, so
                IP bans affect everyone. Turn it on only after enabling it in
                the service, such as proxy-protocol in Paper. Vanilla Minecraft
                does not support it.
              </FieldDescription>
            </div>
          </Field>
        )}
        <ErrorMessage message={error} />
        <Button disabled={!visitors}>
          <Plus data-icon="inline-start" />
          Open tunnel
        </Button>
      </FieldSet>
    </Form>
  )
}
