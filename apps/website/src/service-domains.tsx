import { useState, type FormEvent } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import type { Domain } from '@kloud/protocol/platform'
import { api, type ContainerRow } from './api'
import { matchingZone } from './cloudflare-links'
import { ErrorMessage, usePolling } from './components'
import { Card, CardContent, CardHeader, CardTitle } from './components/ui/card'
import { Button, Input, NativeSelect } from './components/ui/controls'
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSet,
} from './components/ui/field'
import { Form } from './components/ui/form'
import { DomainDns } from './domain-dns'
import type { Host } from './service-configuration'

export function ServiceDomains({
  project,
  slug,
  canDeploy,
  containers,
  hosts,
}: {
  project: string
  slug: string
  canDeploy: boolean
  hosts: Host[]
  containers: ContainerRow[]
}) {
  const [refresh, setRefresh] = useState(0),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const path = `/projects/${project}/services/${slug}/domains`
  const { data, error: loadError } = usePolling<
    {
      id: string
      connector_id: string
      certificates?: Record<string, string>
      dns_status?: Record<string, { status: string; address: string }>
      cloudflare_tunnel?: string | null
      open?: boolean
      target_connector: string | null
      config: Domain
      desired: string | null
      applied: string | null
      error: string | null
    }[]
  >(path, refresh)
  const { data: dns } = usePolling<{ zones: { id: string; name: string }[] }>(
    canDeploy ? `/projects/${project}/dns` : null,
  )
  const [through, setThrough] = useState('server')
  const cloudflare = through === 'cloudflare'
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const form = new FormData(e.currentTarget)
    const target = containers.find(
      (c) => `${c.connector_id}:${c.container_id}` === form.get('target'),
    )
    try {
      if (!target) throw new Error('Select a service container')
      if (cloudflare) {
        const hostname = String(form.get('hostname')).trim().toLowerCase()
        const zone = matchingZone(dns?.zones ?? [], hostname)
        if (!zone)
          throw new Error(
            'Use a name in one of the Cloudflare domains of this project',
          )
        await api(path, 'POST', {
          connector_id: target.connector_id,
          cloudflare: { zone: zone.id },
          config: {
            hostname,
            path: '/',
            port: Number(form.get('port')),
            container: target.data.name,
            network: form.get('network') || undefined,
            https: true,
            redirect: true,
          },
        })
        setRefresh((n) => n + 1)
        return
      }
      const entry = String(form.get('entry') || target.connector_id)
      await api(path, 'POST', {
        connector_id: entry,
        ...(entry === target.connector_id
          ? {}
          : { target_connector: target.connector_id }),
        config: {
          hostname: form.get('hostname'),
          path: form.get('path'),
          port: Number(form.get('port')),
          container: target.data.name,
          network: form.get('network') || undefined,
          https: form.get('https') === 'true',
          redirect: true,
        },
      })
      setRefresh((n) => n + 1)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to save route')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        Visitors arrive at your server, which needs ports 80 and 443 open and a
        DNS record that points to it. With a Cloudflare Tunnel they arrive at
        Cloudflare instead, and the server needs no open port.
      </p>
      <ErrorMessage message={error || loadError} />
      {data?.map((route) => (
        <Card size="compact" key={route.id} className="flex flex-col gap-3">
          <div>
            <p>
              {route.config.hostname}
              {route.config.path}
            </p>
            {route.target_connector && (
              <p className="text-xs text-muted-foreground">
                Received by{' '}
                {hosts.find((h) => h.id === route.connector_id)?.name},
                forwarded to{' '}
                {hosts.find((h) => h.id === route.target_connector)?.name} over
                the private network
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              Routing:{' '}
              {route.error ||
                ((
                  route.cloudflare_tunnel
                    ? route.open
                    : route.applied && route.applied === route.desired
                )
                  ? 'Applied'
                  : 'Pending reconciliation')}
            </p>
          </div>
          <p className="text-xs text-muted-foreground">
            Certificate:{' '}
            {route.cloudflare_tunnel
              ? 'provided by Cloudflare'
              : route.config.https
                ? (route.certificates?.[route.config.hostname] ?? 'pending')
                : 'HTTPS disabled'}
            {route.config.https &&
            route.certificates?.[route.config.hostname] === 'ready' &&
            route.applied === route.desired &&
            !route.error
              ? ' · HTTPS route applied'
              : ''}
          </p>
          {canDeploy && !route.cloudflare_tunnel && (
            <DomainDns
              key={
                route.id +
                JSON.stringify(
                  hosts.find((h) => h.id === route.connector_id)?.dns_targets,
                )
              }
              project={project}
              service={slug}
              route={route.id}
              hostname={route.config.hostname}
              server={hosts.find((h) => h.id === route.connector_id)}
              status={route.dns_status}
              onSaved={() => setRefresh((n) => n + 1)}
            />
          )}
          {canDeploy && (
            <Button
              disabled={busy}
              aria-label={`Remove ${route.config.hostname}`}
              onClick={() => {
                setBusy(true)
                void api(`${path}/${route.id}`, 'DELETE')
                  .then(() => setRefresh((n) => n + 1))
                  .catch((e) => setError(e.message))
                  .finally(() => setBusy(false))
              }}
            >
              <Trash2 data-icon="inline-start" />
            </Button>
          )}
        </Card>
      ))}
      {canDeploy && (
        <Form onSubmit={save}>
          <Card className="flex flex-col gap-4">
            <CardHeader>
              <CardTitle asChild>
                <h2 className="font-semibold">Add domain</h2>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <FieldSet disabled={busy} className="flex flex-col gap-4">
                <Field>
                  <FieldLabel>Visitors connect through</FieldLabel>
                  <NativeSelect
                    aria-label="Visitors connect through"
                    value={through}
                    onChange={(e) => setThrough(e.target.value)}
                  >
                    <option value="server">My server (ports 80 and 443)</option>
                    <option value="cloudflare" disabled={!dns?.zones.length}>
                      Cloudflare Tunnel (no open ports)
                    </option>
                  </NativeSelect>
                  {dns && !dns.zones.length && (
                    <FieldDescription>
                      Connect a Cloudflare domain under Cloud DNS to use a
                      tunnel.
                    </FieldDescription>
                  )}
                </Field>
                <Field>
                  <FieldLabel>Hostname</FieldLabel>
                  <Input
                    name="hostname"
                    required
                    placeholder="app.example.com"
                  />
                </Field>
                <FieldGroup className="grid gap-4 md:grid-cols-2">
                  {!cloudflare && (
                    <Field>
                      <FieldLabel>Path</FieldLabel>
                      <Input name="path" required defaultValue="/" />
                    </Field>
                  )}
                  <Field>
                    <FieldLabel>Container port</FieldLabel>
                    <Input
                      name="port"
                      type="number"
                      min={1}
                      max={65535}
                      required
                      defaultValue={80}
                    />
                  </Field>
                </FieldGroup>
                <Field>
                  <FieldLabel>Service container</FieldLabel>
                  <NativeSelect name="target" required>
                    <option value="">Select container</option>
                    {containers.map((c) => (
                      <option
                        key={`${c.connector_id}:${c.container_id}`}
                        value={`${c.connector_id}:${c.container_id}`}
                      >
                        {c.data.name} · {c.connector_name}
                      </option>
                    ))}
                  </NativeSelect>
                </Field>
                {!cloudflare && hosts.filter((h) => h.mesh).length > 1 && (
                  <Field>
                    <FieldLabel>Visitors arrive at</FieldLabel>
                    <NativeSelect name="entry" aria-label="Visitors arrive at">
                      <option value="">The server running the container</option>
                      {hosts
                        .filter(
                          (h) => h.mesh && h.capabilities.includes('proxy'),
                        )
                        .map((h) => (
                          <option key={h.id} value={h.id}>
                            {h.name}
                          </option>
                        ))}
                    </NativeSelect>
                  </Field>
                )}
                <Field>
                  <FieldLabel>Docker network (optional)</FieldLabel>
                  <Input name="network" placeholder="Chosen automatically" />
                </Field>
                {!cloudflare && (
                  <Field>
                    <FieldLabel>Protocol</FieldLabel>
                    <NativeSelect name="https">
                      <option value="true">
                        HTTPS with automatic certificate
                      </option>
                      <option value="false">HTTP</option>
                    </NativeSelect>
                  </Field>
                )}
                <Button disabled={busy}>
                  <Plus data-icon="inline-start" />
                  Save route
                </Button>
              </FieldSet>
            </CardContent>
          </Card>
        </Form>
      )}
    </div>
  )
}
