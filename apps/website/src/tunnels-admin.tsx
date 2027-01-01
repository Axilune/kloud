import type { GateInfo } from './gate-dialog'
import type {
  CertificateDetails,
  UploadedCertificate,
} from './certificate-dialog'
import { SearchSelect } from './components/ui/search-select'
import { useState, type FormEvent } from 'react'
import { Plus } from 'lucide-react'
import type { MeshSharedTarget, MeshTarget } from '@kloud/protocol/mesh'
import type { Tunnel } from '@kloud/protocol/tunnels'
import { matchingZone } from './cloudflare-links'
import { Button, Checkbox, Input } from './components/ui/controls'
import {
  Field,
  FieldContent,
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
  certificate_details: CertificateDetails | null
  uploaded: UploadedCertificate | null
  gate: GateInfo | null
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
export type Preset = keyof typeof presets

export function describeTarget(target: MeshSharedTarget) {
  return target.kind === 'address'
    ? `${target.host}:${target.port}`
    : target.kind === 'container'
      ? `${target.container}:${target.port}`
      : `port ${target.port}`
}

export function TunnelForm({
  members,
  servers,
  zones,
  containers,
  busy,
  act,
  start,
}: {
  /** What to fill in when the form opens. */
  start?: {
    preset?: Preset
    server?: string
    container?: string
    port?: number | null
  }
  members: Member[]
  servers: Member[]
  zones: Zone[]
  containers: MeshContainer[]
  busy: boolean
  act: (path: string, method: string, body?: unknown) => Promise<boolean>
}) {
  const open = members.find((member) => member.endpoint)
  const [preset, setPreset] = useState<Preset>(start?.preset ?? 'web'),
    [name, setName] = useState(start?.container ?? ''),
    [runsOn, setRunsOn] = useState(
      start?.server ??
        (
          members.find((member) => !member.endpoint) ??
          members[0] ??
          servers[0]!
        ).id,
    ),
    [entryServer, setEntryServer] = useState(
      (open ?? members[0])?.id ?? throughCloudflare,
    ),
    [error, setError] = useState(''),
    [kind, setKind] = useState<MeshTarget['kind']>('container'),
    [port, setPort] = useState(String(start?.port ?? '')),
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
            <SearchSelect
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
            </SearchSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="tunnel-name">Name</FieldLabel>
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
            <SearchSelect
              id="tunnel-server"
              value={runsOn}
              onChange={(e) => setRunsOn(e.target.value)}
            >
              {servers.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name}
                </option>
              ))}
            </SearchSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="tunnel-kind">How it runs there</FieldLabel>
            <SearchSelect
              id="tunnel-kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as MeshTarget['kind'])}
            >
              <option value="container">In a Docker container</option>
              <option value="server">Directly on that server</option>
              <option value="address">
                On another device in that server's network
              </option>
            </SearchSelect>
          </Field>
          {kind !== 'server' && (
            <Field>
              <FieldLabel htmlFor="tunnel-host">
                {kind === 'container' ? 'Container' : 'Device address'}
              </FieldLabel>
              {kind === 'container' && available.length ? (
                <SearchSelect
                  id="tunnel-host"
                  name="host"
                  required
                  defaultValue={start?.container}
                >
                  {available.map((item) => (
                    <option key={item.name} value={item.name}>
                      {item.name}
                      {item.image ? ` (${item.image})` : ''}
                    </option>
                  ))}
                </SearchSelect>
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
            <SearchSelect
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
            </SearchSelect>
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
            <FieldContent>
              <FieldLabel htmlFor="tunnel-proxy">
                Send visitor addresses (PROXY protocol)
              </FieldLabel>
              <FieldDescription>
                Without it the service sees every visitor under one address, so
                IP bans affect everyone. Turn it on only after enabling it in
                the service, such as proxy-protocol in Paper. Vanilla Minecraft
                does not support it.
              </FieldDescription>
            </FieldContent>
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
