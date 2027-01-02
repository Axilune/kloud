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
  /** Visitors from the internet can reach it. */
  visitors?: boolean
  enabled?: boolean
  supported?: boolean
  cloudflare?: boolean
  proxy?: boolean
  dns_address?: string | null
}
interface Zone {
  id: string
  name: string
}
const throughCloudflare = 'cloudflare'

/**
 * Visitors go straight to the server that runs it, unless only another one has
 * a public address.
 */
export function arrivesAt(runsOn: Member | undefined, others: Member[]) {
  const reached = (member: Member) => member.endpoint || member.visitors
  if (!runsOn || !runsOn.enabled || reached(runsOn)) return runsOn
  return others.find(reached) ?? runsOn
}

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
  servers,
  zones,
  containers,
  busy,
  open: save,
  start,
}: {
  /** What to fill in when the form opens. */
  start?: {
    preset?: Preset
    server?: string
    container?: string
    port?: number | null
    direct?: boolean
  }
  servers: Member[]
  zones: Zone[]
  containers: MeshContainer[]
  busy: boolean
  /** The zone is where its DNS record goes, when Kloud makes it. */
  open: (body: unknown, zone?: string) => void
}) {
  const [preset, setPreset] = useState<Preset>(start?.preset ?? 'web'),
    [name, setName] = useState(start?.container ?? ''),
    [runsOn, setRunsOn] = useState(
      servers.find((member) => member.id === start?.server)?.id ??
        servers[0]!.id,
    ),
    // Empty until someone chooses, so it follows the server above.
    [entryServer, setEntryServer] = useState(''),
    [hostname, setHostname] = useState(''),
    [record, setRecord] = useState(true),
    [error, setError] = useState(''),
    [kind, setKind] = useState<MeshTarget['kind']>(
      start?.direct ? 'server' : 'container',
    ),
    [port, setPort] = useState(String(start?.port ?? '')),
    [publicPort, setPublicPort] = useState(''),
    [https, setHttps] = useState(true),
    [proxyProtocol, setProxyProtocol] = useState(false)
  const { entry } = presets[preset]
  const server = servers.find((member) => member.id === runsOn)
  // The server itself joins the private network when it is not in there yet.
  const entries =
    server?.enabled || server?.supported
      ? servers.filter(
          (member) =>
            (member.enabled || member.id === runsOn) &&
            (entry !== 'domain' || member.proxy !== false),
        )
      : []
  const cloudflare =
    entry === 'domain' && !!server?.cloudflare && zones.length > 0
  const visitors =
    entryServer === throughCloudflare && cloudflare
      ? throughCloudflare
      : ((
          entries.find((member) => member.id === entryServer) ??
          entries.find(
            (member) => member.id === arrivesAt(server, entries)?.id,
          ) ??
          entries[0]
        )?.id ?? (cloudflare ? throughCloudflare : ''))
  const arrival = servers.find((member) => member.id === visitors)
  const address_ = hostname.trim().toLowerCase(),
    zone = matchingZone(zones, address_)
  const makesRecord = !!zone && !!arrival?.dns_address
  const available = containers.filter((item) => item.connector_id === runsOn)
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const text = (key: string) => String(form.get(key) ?? '').trim()
    const target =
      kind === 'server'
        ? { kind, port: Number(port) }
        : kind === 'container'
          ? { kind, container: text('host'), port: Number(port) }
          : { kind, host: text('host'), port: Number(port) }
    setError('')
    if (visitors === throughCloudflare && !zone)
      return setError(
        `Use a name in one of your Cloudflare domains: ${zones.map((z) => z.name).join(', ')}`,
      )
    save(
      {
        name,
        connector_id: runsOn,
        entry_connector: visitors === throughCloudflare ? runsOn : visitors,
        target,
        entry:
          visitors === throughCloudflare
            ? { kind: 'cloudflare', hostname: address_, zone: zone!.id }
            : entry === 'domain'
              ? { kind: 'domain', hostname: address_, https }
              : {
                  kind: 'port',
                  protocol: entry,
                  port: Number(publicPort),
                  proxy_protocol: entry === 'tcp' && proxyProtocol,
                },
      },
      entry === 'domain' && makesRecord && record ? zone!.id : undefined,
    )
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
                  {member.id === runsOn ? ' (the same server)' : ''}
                </option>
              ))}
              {cloudflare && (
                <option value={throughCloudflare}>
                  Cloudflare Tunnel (no open ports)
                </option>
              )}
            </SearchSelect>
            <FieldDescription>
              {!visitors
                ? "Update this server's connector first. Cloudflare can only be used for websites."
                : arrival && arrival.id !== runsOn
                  ? `${arrival.name} passes them on over the private network.`
                  : arrival
                    ? `They go straight to ${arrival.name}, which has to be reachable from the internet.`
                    : 'The server needs no open port.'}
            </FieldDescription>
          </Field>
          {entry === 'domain' ? (
            <Field>
              <FieldLabel htmlFor="tunnel-hostname">Domain</FieldLabel>
              <Input
                id="tunnel-hostname"
                name="hostname"
                required
                autoComplete="off"
                spellCheck={false}
                placeholder="media.example.com"
                value={hostname}
                onChange={(e) => setHostname(e.target.value)}
              />
              <FieldDescription>
                {visitors === throughCloudflare
                  ? 'Kloud creates the DNS record. Cloudflare provides HTTPS.'
                  : makesRecord && record
                    ? `Kloud points it at ${arrival!.dns_address}. A record that exists is left alone.`
                    : `Point its DNS record at ${arrival?.dns_address ?? 'that server'} first.`}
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
        {entry === 'domain' && makesRecord && (
          <Field orientation="horizontal">
            <Checkbox
              id="tunnel-record"
              checked={record}
              onCheckedChange={(value) => setRecord(value === true)}
            />
            <FieldLabel htmlFor="tunnel-record">
              Create the DNS record in Cloudflare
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
        <Button variant="primary" className="self-start" disabled={!visitors}>
          <Plus data-icon="inline-start" />
          Open to the internet
        </Button>
      </FieldSet>
    </Form>
  )
}
