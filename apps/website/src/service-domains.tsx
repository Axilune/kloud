import { SearchSelect } from './components/ui/search-select'
import { useRef, useState, type FormEvent } from 'react'
import { Trash2 } from 'lucide-react'
import type { Domain } from '@kloud/protocol/platform'
import { api, type ContainerRow } from './api'
import {
  CertificateDialog,
  describeCertificate,
  type CertificateDetails,
  type UploadedCertificate,
} from './certificate-dialog'
import { matchingZone } from './cloudflare-links'
import { ErrorMessage, usePolling } from './components'
import { StateMark, type State } from './components/state-mark'
import { Card } from './components/ui/card'
import { CollapsibleSection } from './components/ui/collapsible'
import { useConfirmation } from './components/ui/confirmation-dialog'
import { Button, Checkbox, Input } from './components/ui/controls'
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSet,
} from './components/ui/field'
import { Form } from './components/ui/form'
import { describeGate, GateDialog, type GateInfo } from './gate-dialog'
import { DnsDialog, dnsMoved, type DnsStatus } from './domain-dns'
import { Nothing, Row, RowList, Section } from './page'
import { effectiveAddresses } from './server-addresses'
import type { Host } from './service-configuration'
import { useAction } from './use-action'
import { GenerateName, useWildcards, wildcardOf } from './wildcard-names'

interface Route {
  id: string
  connector_id: string
  certificate_state: 'ready' | 'pending' | 'error'
  certificate: CertificateDetails | null
  uploaded: UploadedCertificate | null
  /** The login in front of it. */
  gate?: GateInfo | null
  /** It shares a certificate with other names, which hides this one. */
  wildcard?: {
    name: string
    expires: string | null
    error: string | null
  } | null
  dns_status?: DnsStatus
  cloudflare_tunnel?: string | null
  open?: boolean
  target_connector: string | null
  /** Where visitors arrived before, and still can. */
  former_entry: string | null
  config: Domain
  desired: string | null
  applied: string | null
  error: string | null
}
const describeShared = (shared: Route['wildcard']) =>
  shared
    ? `Unlisted. Uses the certificate of *.${shared.name}${shared.error && !shared.expires ? `, which is missing: ${shared.error}` : shared.expires ? '.' : ', which Kloud is getting now.'}`
    : ''
function routeState(route: Route): { state: State; label: string } {
  if (route.error) return { state: 'failed', label: 'Not working' }
  const waiting = route.cloudflare_tunnel
    ? !route.open
    : !route.applied || route.applied !== route.desired
  if (waiting) return { state: 'deploying', label: 'Being set up' }
  if (
    !route.cloudflare_tunnel &&
    route.config.https &&
    route.certificate_state !== 'ready'
  )
    return route.certificate_state === 'error'
      ? { state: 'failed', label: 'No HTTPS yet' }
      : { state: 'deploying', label: 'Getting a certificate' }
  return { state: 'running', label: 'Works' }
}

export function ServiceDomains({
  project,
  slug,
  canDeploy,
  containers,
  hosts,
  ports,
}: {
  project: string
  slug: string
  canDeploy: boolean
  /** What listens where, when Kloud knows it. */
  ports?: { port: number; label: string }[]
  hosts: Host[]
  containers: ContainerRow[]
}) {
  const [refresh, setRefresh] = useState(0)
  const changed = () => setRefresh((n) => n + 1)
  const { busy, error, setError, run } = useAction(changed)
  const { confirm, confirmationDialog } = useConfirmation()
  const path = `/projects/${project}/services/${slug}/domains`
  const { data, error: loadError } = usePolling<Route[]>(path, refresh)
  const { data: dns } = usePolling<{ zones: { id: string; name: string }[] }>(
    canDeploy ? `/projects/${project}/dns` : null,
  )
  const [open, setOpen] = useState<{
    id: string
    kind: 'dns' | 'certificate' | 'gate'
  }>()
  const [hostname, setHostname] = useState(''),
    [through, setThrough] = useState('server'),
    [record, setRecord] = useState(true)
  const wildcards = useWildcards(canDeploy ? `project=${project}` : null)
  const cloudflare = through === 'cloudflare'
  const name = hostname.trim().toLowerCase()
  const zone = matchingZone(dns?.zones ?? [], name)
  // Its DNS record is there already, for all names at once.
  const shared = cloudflare ? undefined : wildcardOf(wildcards, name)
  const formRef = useRef<HTMLFormElement>(null)
  const shown = data?.find((route) => route.id === open?.id)
  const keyOf = (item: ContainerRow) =>
    `${item.connector_id}:${item.container_id}`
  const hostOf = (id: string) => hosts.find((host) => host.id === id)

  // Straight to the server that runs the app, unless only another one in the
  // private network has a public address.
  const forwarder = (runsOn: string) => {
    const own = hostOf(runsOn)
    return own?.mesh && !own.mesh_public
      ? hosts.find(
          (host) => host.mesh_public && host.capabilities.includes('proxy'),
        )
      : undefined
  }
  const usual = containers[0] && forwarder(containers[0].connector_id)

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void save(event.currentTarget, name)
  }
  async function save(element: HTMLFormElement, name: string) {
    const form = new FormData(element)
    const shared = cloudflare ? undefined : wildcardOf(wildcards, name)
    const target = containers.find((item) => keyOf(item) === form.get('target'))
    const done = await run('save', async () => {
      if (!target) throw new Error('Deploy the app first.')
      const config = {
        hostname: name,
        path: cloudflare ? '/' : form.get('path') || '/',
        port: Number(form.get('port')),
        container: target.data.name,
        network: form.get('network') || undefined,
        https: cloudflare || form.get('https') === 'true',
        redirect: true,
      }
      if (cloudflare) {
        if (!zone)
          throw new Error(
            'Use a name in one of the Cloudflare domains of this project.',
          )
        await api(path, 'POST', {
          connector_id: target.connector_id,
          cloudflare: { zone: zone.id },
          config,
        })
        return
      }
      const entry = String(
        shared?.connector_id ||
          form.get('entry') ||
          forwarder(target.connector_id)?.id ||
          target.connector_id,
      )
      const { id } = await api<{ id: string }>(path, 'POST', {
        connector_id: entry,
        ...(entry === target.connector_id
          ? {}
          : { target_connector: target.connector_id }),
        config,
      })
      const address = effectiveAddresses(hostOf(entry)).ipv4
      if (!shared && zone && record && address)
        await api(`${path}/${id}/dns`, 'POST', {
          zone: zone.id,
          type: 'A',
          address,
        }).catch((e: Error) => {
          changed()
          throw new Error(
            `The domain was added, but its DNS record was not: ${e.message}`,
          )
        })
    })
    if (done) setHostname('')
  }
  return (
    <>
      {confirmationDialog}
      <ErrorMessage message={error || loadError} />
      {data?.length ? (
        <RowList>
          {data.map((route) => {
            const { config } = route
            const server = hostOf(route.connector_id)
            const status = routeState(route)
            const own = canDeploy && !route.cloudflare_tunnel
            return (
              <Row
                key={route.id}
                title={
                  <a
                    href={`${config.https ? 'https' : 'http'}://${config.hostname}${config.path}`}
                    target="_blank"
                    rel="noreferrer"
                    className="hover:underline"
                  >
                    {config.hostname}
                    {config.path !== '/' && config.path}
                  </a>
                }
                detail={
                  <>
                    {route.cloudflare_tunnel
                      ? 'Visitors arrive at Cloudflare, which also provides the certificate.'
                      : config.https
                        ? describeShared(route.wildcard) ||
                          describeCertificate(
                            route.certificate,
                            route.uploaded,
                          ) ||
                          "Kloud gets a free certificate from Let's Encrypt."
                        : 'Without HTTPS.'}
                    {ports && (
                      <span className="block">
                        {ports.find((item) => item.port === config.port)
                          ?.label ?? `Port ${config.port}`}
                      </span>
                    )}
                    {route.gate && (
                      <span className="block">{describeGate(route.gate)}</span>
                    )}
                    {route.target_connector && (
                      <span className="block">
                        Visitors arrive at {server?.name}, which passes them to{' '}
                        {hostOf(route.target_connector)?.name} over the private
                        network.
                      </span>
                    )}
                    {route.former_entry && (
                      <span className="block">
                        Visitors can arrive at {server?.name} now. Change the
                        DNS record to its address. {route.former_entry} still
                        passes on everyone who arrives there.
                      </span>
                    )}
                    {(route.error || route.certificate?.error) && (
                      <span className="block text-status-danger">
                        {route.error || route.certificate?.error}
                      </span>
                    )}
                    {own &&
                      !route.wildcard &&
                      dnsMoved(server, route.dns_status) && (
                        <span className="block text-status-warning">
                          The address of the server changed. Update the DNS
                          record.
                        </span>
                      )}
                  </>
                }
              >
                <StateMark state={status.state} label={status.label} />
                {own && !route.wildcard && (
                  <Button
                    onClick={() => setOpen({ id: route.id, kind: 'dns' })}
                  >
                    DNS record
                  </Button>
                )}
                {own && route.target_connector && !route.wildcard && (
                  <Button
                    disabled={!!busy}
                    onClick={async () => {
                      const next = hostOf(route.target_connector!)?.name
                      if (
                        await confirm({
                          title: `Let visitors arrive at ${next}?`,
                          description: `${next} needs ports 80 and 443 open. Both servers then work, so you can change the DNS record of ${config.hostname} afterwards without a gap.`,
                          actionLabel: `Use ${next}`,
                        })
                      )
                        void run('arrival', () =>
                          api(`${path}/${route.id}/arrival`, 'POST', {}),
                        )
                    }}
                  >
                    Arrive at {hostOf(route.target_connector)?.name}
                  </Button>
                )}
                {own && route.former_entry && (
                  <Button
                    disabled={!!busy}
                    onClick={async () => {
                      if (
                        await confirm({
                          title: `Stop using ${route.former_entry}?`,
                          description: `Only do this after changing the DNS record of ${config.hostname}, and best a day later. Whoever still arrives at ${route.former_entry} gets an error.`,
                          actionLabel: 'DNS has changed',
                        })
                      )
                        void run('arrival', () =>
                          api(`${path}/${route.id}/arrival`, 'DELETE'),
                        )
                    }}
                  >
                    DNS has changed
                  </Button>
                )}
                {own && config.https && (
                  <Button
                    onClick={() => setOpen({ id: route.id, kind: 'gate' })}
                  >
                    Login
                  </Button>
                )}
                {own && config.https && !route.wildcard && (
                  <Button
                    onClick={() =>
                      setOpen({ id: route.id, kind: 'certificate' })
                    }
                  >
                    Certificate
                  </Button>
                )}
                {canDeploy && (
                  <Button
                    size="icon"
                    variant="ghost"
                    disabled={!!busy}
                    aria-label={`Remove ${config.hostname}`}
                    title="Remove"
                    onClick={async () => {
                      if (
                        await confirm({
                          title: `Remove ${config.hostname}?`,
                          description: `Visitors no longer reach the app there. The app keeps running.${route.uploaded ? ' The certificate you uploaded is deleted too.' : ''}`,
                          actionLabel: 'Remove domain',
                          variant: 'destructive',
                        })
                      )
                        void run('remove', () =>
                          api(`${path}/${route.id}`, 'DELETE'),
                        )
                    }}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                )}
              </Row>
            )
          })}
        </RowList>
      ) : (
        data && <Nothing title="No domain yet" />
      )}
      {shown && open?.kind === 'dns' && (
        <DnsDialog
          project={project}
          path={`${path}/${shown.id}`}
          hostname={shown.config.hostname}
          server={hostOf(shown.connector_id)}
          onClose={() => setOpen(undefined)}
          onSaved={changed}
        />
      )}
      {shown && open?.kind === 'certificate' && (
        <CertificateDialog
          path={`${path}/${shown.id}`}
          hostname={shown.config.hostname}
          uploaded={shown.uploaded}
          onClose={() => setOpen(undefined)}
          onSaved={changed}
        />
      )}
      {shown && open?.kind === 'gate' && (
        <GateDialog
          path={`${path}/${shown.id}`}
          hostname={shown.config.hostname}
          gate={shown.gate}
          onClose={() => setOpen(undefined)}
          onSaved={changed}
        />
      )}
      {canDeploy && (
        <Section title="Add a domain">
          <Card>
            <Form
              ref={formRef}
              onSubmit={submit}
              onChange={() => error && setError('')}
            >
              <FieldSet disabled={!!busy} className="flex flex-col gap-4">
                {!cloudflare && !!wildcards.length && (
                  <div className="flex flex-col gap-2">
                    <GenerateName
                      wildcards={wildcards}
                      disabled={!!busy || !containers.length}
                      onName={(generated) => {
                        // Adds it right away, when the rest is filled in.
                        setHostname(generated)
                        const form = formRef.current
                        const port = form?.elements.namedItem('port')
                        if (
                          form &&
                          (ports ||
                            (port instanceof HTMLInputElement &&
                              port.reportValidity()))
                        )
                          void save(form, generated)
                      }}
                    />
                    <FieldDescription>
                      Gives the app a random, unlisted name with the{' '}
                      {ports ? 'choice' : 'port'} below. Nobody finds it in
                      public lists, but everyone who has the link can open it.
                    </FieldDescription>
                  </div>
                )}
                <FieldGroup className="grid items-start gap-4 sm:grid-cols-[minmax(0,1fr)_140px]">
                  <Field>
                    <FieldLabel>Domain</FieldLabel>
                    <Input
                      name="hostname"
                      required
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="app.example.com"
                      value={hostname}
                      onChange={(event) => setHostname(event.target.value)}
                    />
                    <FieldDescription>
                      {cloudflare
                        ? 'Cloudflare passes visitors on, so the server needs no open port.'
                        : shared
                          ? `Arrives at ${shared.server} and shares the certificate of all names there.`
                          : usual
                            ? `HTTPS is set up for you. Visitors arrive at ${usual.name}, which passes them on, unless you choose another server below.`
                            : 'HTTPS is set up for you. Visitors go straight to the server of the app, which needs ports 80 and 443 open.'}
                    </FieldDescription>
                  </Field>
                  <Field>
                    <FieldLabel>
                      {ports ? 'Opens' : 'Port of the app'}
                    </FieldLabel>
                    {ports ? (
                      <SearchSelect name="port">
                        {ports.map((item) => (
                          <option key={item.port} value={item.port}>
                            {item.label}
                          </option>
                        ))}
                      </SearchSelect>
                    ) : (
                      <Input
                        name="port"
                        type="number"
                        min={1}
                        max={65535}
                        required
                        defaultValue={data?.[0]?.config.port ?? 80}
                        key={data?.[0]?.config.port ?? 80}
                      />
                    )}
                  </Field>
                </FieldGroup>
                {!cloudflare && !shared && zone && (
                  <Field orientation="horizontal">
                    <Checkbox
                      id="domain-record"
                      checked={record}
                      onCheckedChange={(value) => setRecord(value === true)}
                    />
                    <FieldLabel htmlFor="domain-record">
                      Create the DNS record in Cloudflare
                    </FieldLabel>
                  </Field>
                )}
                {!!dns?.zones.length && (
                  <Field>
                    <FieldLabel>Visitors connect through</FieldLabel>
                    <SearchSelect
                      value={through}
                      onChange={(event) => setThrough(event.target.value)}
                    >
                      <option value="server">My server</option>
                      <option value="cloudflare">
                        A Cloudflare Tunnel, without open ports
                      </option>
                    </SearchSelect>
                  </Field>
                )}
                {containers.length > 1 && (
                  <Field>
                    <FieldLabel>Container</FieldLabel>
                    <SearchSelect name="target" required>
                      {containers.map((item) => (
                        <option key={keyOf(item)} value={keyOf(item)}>
                          {item.data.name} on {item.connector_name}
                        </option>
                      ))}
                    </SearchSelect>
                  </Field>
                )}
                {containers.length === 1 && (
                  <input
                    type="hidden"
                    name="target"
                    value={keyOf(containers[0]!)}
                  />
                )}
                <CollapsibleSection title="More options">
                  <div className="flex flex-col gap-4">
                    {!cloudflare && (
                      <FieldGroup className="grid gap-4 sm:grid-cols-2">
                        <Field>
                          <FieldLabel>Encryption</FieldLabel>
                          <SearchSelect name="https">
                            <option value="true">HTTPS</option>
                            <option value="false">Plain HTTP</option>
                          </SearchSelect>
                        </Field>
                        <Field>
                          <FieldLabel>Only below this path</FieldLabel>
                          <Input name="path" defaultValue="/" />
                        </Field>
                      </FieldGroup>
                    )}
                    {!cloudflare &&
                      !shared &&
                      hosts.filter((h) => h.mesh).length > 1 && (
                        <Field>
                          <FieldLabel>Visitors arrive at</FieldLabel>
                          <SearchSelect name="entry">
                            <option value="">
                              {usual
                                ? `Chosen for you (${usual.name})`
                                : 'The server that runs the app'}
                            </option>
                            {hosts
                              .filter(
                                (h) =>
                                  h.mesh && h.capabilities.includes('proxy'),
                              )
                              .map((h) => (
                                <option key={h.id} value={h.id}>
                                  {h.name}
                                </option>
                              ))}
                          </SearchSelect>
                        </Field>
                      )}
                    <Field>
                      <FieldLabel>Docker network</FieldLabel>
                      <Input name="network" placeholder="Chosen for you" />
                    </Field>
                  </div>
                </CollapsibleSection>
                <Button variant="primary" className="self-start">
                  {busy === 'save' ? 'Adding…' : 'Add domain'}
                </Button>
              </FieldSet>
            </Form>
          </Card>
        </Section>
      )}
    </>
  )
}
