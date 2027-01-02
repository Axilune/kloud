import { SearchSelect } from './components/ui/search-select'
import { useRef, useState, type FormEvent } from 'react'
import { Ellipsis, ExternalLink, LockKeyhole, Plus } from 'lucide-react'
import type { Domain } from '@kloud/protocol/platform'
import { api, type ContainerRow } from './api'
import {
  CertificateDialog,
  day,
  describeCertificate,
  type CertificateDetails,
  type UploadedCertificate,
} from './certificate-dialog'
import { matchingZone } from './cloudflare-links'
import { ErrorMessage, usePolling } from './components'
import { StateMark, type State } from './components/state-mark'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './components/ui/dropdown-menu'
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
import { cn } from '@/lib/utils'
import { effectiveAddresses } from './server-addresses'
import type { Host } from './service-configuration'
import { useAction } from './use-action'
import { GenerateName, useWildcards, wildcardOf } from './wildcard-names'

/** A domain of an app, and how far it is. */
export interface AppRoute {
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
type Step = { title: string; detail: string; state: State }
/** What has to work before a visitor sees the app, in that order. */
function routeSteps(route: AppRoute, server?: Host): Step[] {
  const { config, wildcard } = route
  const address = effectiveAddresses(server).ipv4
  const arrived = route.cloudflare_tunnel
    ? !!route.open
    : !!route.applied && route.applied === route.desired
  const made = route.dns_status?.A ?? route.dns_status?.AAAA
  const certificate: Step = {
    title: 'Certificate',
    ...(route.cloudflare_tunnel
      ? { state: 'done', detail: 'From Cloudflare' }
      : !config.https
        ? { state: 'stopped', detail: 'Off, so visitors use plain HTTP' }
        : wildcard
          ? wildcard.expires
            ? { state: 'done', detail: `Shares that of *.${wildcard.name}` }
            : {
                state: wildcard.error ? 'failed' : 'deploying',
                detail: wildcard.error ?? 'Kloud is getting it now',
              }
          : route.certificate_state === 'ready'
            ? {
                state: 'done',
                detail: route.certificate?.expires
                  ? route.certificate.source === 'uploaded'
                    ? `Yours, until ${day(route.certificate.expires)}`
                    : `Renews by itself before ${day(route.certificate.expires)}`
                  : 'Renews by itself',
              }
            : route.certificate_state === 'error'
              ? { state: 'failed', detail: 'It could not be made yet' }
              : arrived
                ? {
                    state: 'deploying',
                    detail: 'Usually takes under a minute',
                  }
                : { state: 'new', detail: 'Comes after that' }),
  }
  return [
    {
      title: 'DNS record',
      ...(route.cloudflare_tunnel
        ? { state: 'done', detail: 'Created in Cloudflare' }
        : wildcard
          ? { state: 'done', detail: `Included in *.${wildcard.name}` }
          : dnsMoved(server, route.dns_status)
            ? { state: 'warning', detail: 'Points at the old address' }
            : made
              ? { state: 'done', detail: `Points at ${made.address}` }
              : {
                  // Nothing looks whether a record made elsewhere is right.
                  state: route.certificate_state === 'ready' ? 'done' : 'new',
                  detail: address
                    ? `Has to point at ${address}`
                    : 'Has to point at the server',
                }),
    },
    {
      title: route.cloudflare_tunnel
        ? 'Arrives through a tunnel'
        : `Arrives at ${server?.name ?? 'the server'}`,
      ...(route.error
        ? { state: 'failed', detail: 'Not working' }
        : arrived
          ? {
              state: 'done',
              detail: route.cloudflare_tunnel
                ? 'No open port is needed'
                : 'The server knows this address',
            }
          : { state: 'deploying', detail: 'Being set up' }),
    },
    certificate,
  ]
}
const describeShared = (shared: AppRoute['wildcard']) =>
  shared
    ? `Unlisted. Uses the certificate of *.${shared.name}${shared.error && !shared.expires ? `, which is missing: ${shared.error}` : shared.expires ? '.' : ', which Kloud is getting now.'}`
    : ''
export function routeState(route: AppRoute): { state: State; label: string } {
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
  const { data, error: loadError } = usePolling<AppRoute[]>(path, refresh)
  const { data: dns } = usePolling<{ zones: { id: string; name: string }[] }>(
    canDeploy ? `/projects/${project}/dns` : null,
  )
  const [open, setOpen] = useState<{
    id: string
    kind: 'dns' | 'certificate' | 'gate'
  }>()
  const [adding, setAdding] = useState(false)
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
    if (done) {
      setHostname('')
      setAdding(false)
    }
  }
  const gated = data?.filter(
    (route) => route.config.https && !route.cloudflare_tunnel,
  )
  function address(route: AppRoute) {
    const { config } = route
    const server = hostOf(route.connector_id)
    const status = routeState(route)
    const own = canDeploy && !route.cloudflare_tunnel
    const moved = own && !route.wildcard && dnsMoved(server, route.dns_status)
    const target = route.target_connector && hostOf(route.target_connector)
    const certificate = route.wildcard
      ? describeShared(route.wildcard)
      : route.uploaded && describeCertificate(route.certificate, route.uploaded)
    const problem =
      route.error || route.certificate?.error || route.wildcard?.error
    const url = `${config.https ? 'https' : 'http'}://${config.hostname}${config.path}`
    const change = (kind: 'dns' | 'certificate' | 'gate') =>
      setOpen({ id: route.id, kind })
    const useTarget = async () => {
      const next = target ? target.name : 'the other server'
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
    }
    const endFormer = async () => {
      if (
        await confirm({
          title: `Stop using ${route.former_entry}?`,
          description: `Only do this after changing the DNS record of ${config.hostname}, and best a day later. Whoever still arrives at ${route.former_entry} gets an error.`,
          actionLabel: 'DNS has changed',
        })
      )
        void run('arrival', () => api(`${path}/${route.id}/arrival`, 'DELETE'))
    }
    const remove = async () => {
      if (
        await confirm({
          title: `Remove ${config.hostname}?`,
          description: `Visitors no longer reach the app there. The app keeps running.${route.uploaded ? ' The certificate you uploaded is deleted too.' : ''}`,
          actionLabel: 'Remove domain',
          variant: 'destructive',
        })
      )
        void run('remove', () => api(`${path}/${route.id}`, 'DELETE'))
    }
    return (
      <>
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="min-w-0 flex-[1_1_300px]">
            <div className="text-[15px] font-semibold break-words">
              {config.hostname}
              {config.path !== '/' && config.path}
            </div>
            <div className="mt-0.5 text-[13px] text-muted-foreground">
              {ports
                ? `Opens ${ports.find((item) => item.port === config.port)?.label ?? `port ${config.port}`}`
                : `Goes to port ${config.port}`}
              {target &&
                `. ${server?.name} passes visitors on to ${target.name} over the private network`}
            </div>
          </div>
          <StateMark state={status.state} label={status.label} />
          {own && route.former_entry && (
            <Button size="sm" disabled={!!busy} onClick={endFormer}>
              DNS has changed
            </Button>
          )}
          {moved && (
            <Button size="sm" onClick={() => change('dns')}>
              Update DNS record
            </Button>
          )}
          <Button asChild size="sm">
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              aria-label={`Open ${config.hostname}`}
            >
              Open
              <ExternalLink aria-hidden="true" />
            </a>
          </Button>
          {canDeploy && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="icon-sm"
                  disabled={!!busy}
                  aria-label={`More for ${config.hostname}`}
                >
                  <Ellipsis aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {own && !route.wildcard && (
                  <DropdownMenuItem onSelect={() => change('dns')}>
                    DNS record
                  </DropdownMenuItem>
                )}
                {own && config.https && !route.wildcard && (
                  <DropdownMenuItem onSelect={() => change('certificate')}>
                    Certificate
                  </DropdownMenuItem>
                )}
                {own && config.https && (
                  <DropdownMenuItem onSelect={() => change('gate')}>
                    Login
                  </DropdownMenuItem>
                )}
                {own && target && !route.wildcard && (
                  <DropdownMenuItem onSelect={() => void useTarget()}>
                    Arrive at {target.name}
                  </DropdownMenuItem>
                )}
                {own && <DropdownMenuSeparator />}
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={() => void remove()}
                >
                  Remove
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        <ol className="m-0 mt-4 grid list-none grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-3 p-0">
          {routeSteps(route, server).map((step) => (
            <li
              key={step.title}
              className={cn(
                'min-w-0 border-t-2 pt-[9px]',
                step.state === 'done'
                  ? 'border-primary'
                  : step.state === 'failed'
                    ? 'border-status-danger'
                    : ['deploying', 'warning'].includes(step.state)
                      ? 'border-status-warning'
                      : 'border-control',
              )}
            >
              <StateMark
                state={step.state}
                label={step.title}
                className="whitespace-normal text-foreground"
              />
              <div className="mt-0.5 ml-[18px] text-[12.5px] break-words text-muted-foreground">
                {step.detail}
              </div>
            </li>
          ))}
        </ol>
        {(problem || certificate || route.former_entry || moved) && (
          <div className="mt-3 flex flex-col gap-1 text-[13px] text-muted-foreground">
            {problem && <p className="text-status-danger">{problem}</p>}
            {certificate && <p>{certificate}</p>}
            {route.former_entry && (
              <p>
                Visitors can arrive at {server?.name} now. Change the DNS record
                to its address. {route.former_entry} still passes on everyone
                who arrives there.
              </p>
            )}
            {moved && (
              <p className="text-status-warning">
                The address of the server changed. Update the DNS record.
              </p>
            )}
          </div>
        )}
      </>
    )
  }
  const addForm = (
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
                {ports ? 'choice' : 'port'} below. Nobody finds it in public
                lists, but everyone who has the link can open it.
              </FieldDescription>
            </div>
          )}
          <FieldGroup className="grid items-start gap-4 sm:grid-cols-[minmax(0,1fr)_140px]">
            <Field>
              <FieldLabel>Domain</FieldLabel>
              <Input
                name="hostname"
                required
                autoFocus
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
              <FieldLabel>{ports ? 'Opens' : 'Port of the app'}</FieldLabel>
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
            <input type="hidden" name="target" value={keyOf(containers[0]!)} />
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
                          (h) => h.mesh && h.capabilities.includes('proxy'),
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
          <div className="flex flex-wrap gap-2">
            <Button variant="primary">
              {busy === 'save' ? 'Adding…' : 'Add domain'}
            </Button>
            <Button
              type="button"
              onClick={() => {
                setAdding(false)
                setError('')
              }}
            >
              Cancel
            </Button>
          </div>
        </FieldSet>
      </Form>
    </Card>
  )
  return (
    <>
      {confirmationDialog}
      <ErrorMessage message={error || loadError} />
      <Section
        title="Addresses"
        action={
          canDeploy &&
          !adding && (
            <Button variant="primary" onClick={() => setAdding(true)}>
              <Plus aria-hidden="true" />
              Add a domain
            </Button>
          )
        }
      >
        {canDeploy && adding && addForm}
        {data?.length ? (
          <Card size="flush" asChild>
            <ul className="m-0 list-none divide-y divide-border p-0">
              {data.map((route) => (
                <li key={route.id} className="px-5 py-[18px]">
                  {address(route)}
                </li>
              ))}
            </ul>
          </Card>
        ) : (
          data &&
          !adding && (
            <Nothing title="No domain yet">
              <p className="text-[13px] text-muted-foreground">
                Only other apps can reach this one.
              </p>
            </Nothing>
          )
        )}
      </Section>
      {!!gated?.length && canDeploy && (
        <Section
          title="Login in front of it"
          description="Visitors log in before anything reaches the app. It also works while this dashboard is off."
        >
          <RowList>
            {gated.map((route) => (
              <Row
                key={route.id}
                icon={
                  <LockKeyhole
                    className="size-4 shrink-0 self-center text-muted-foreground"
                    aria-hidden="true"
                  />
                }
                title={route.config.hostname}
                detail={
                  route.gate
                    ? describeGate(route.gate)
                    : 'Everyone can open it.'
                }
              >
                <Button
                  aria-label={`${route.gate ? 'Change' : 'Add'} login of ${route.config.hostname}`}
                  onClick={() => setOpen({ id: route.id, kind: 'gate' })}
                >
                  {route.gate ? 'Change login' : 'Add login'}
                </Button>
              </Row>
            ))}
          </RowList>
        </Section>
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
    </>
  )
}
