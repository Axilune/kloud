import { SearchSelect } from './components/ui/search-select'
import { useConfirmation } from './components/ui/confirmation-dialog'
import { Plus, Trash2 } from 'lucide-react'
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSet,
} from './components/ui/field'
import { Form } from './components/ui/form'
import { CollapsibleSection } from './components/ui/collapsible'
import { StateMark } from './components/state-mark'
import { Row, RowList, Section } from './page'
import { useState } from 'react'
import type { ListenerConfig } from '@kloud/protocol/forwarding'
import { api, type ContainerRow } from './api'
import { usePolling, ErrorMessage } from './components'
import { Button, Input, Textarea } from './components/ui/controls'
import { Card } from './components/ui/card'

interface Listener {
  id: string
  connector_id: string
  config: ListenerConfig
  applied: boolean
  error: string | null
  reported: string | null
}
export function ServiceListeners({
  project,
  service,
  containers,
  canDeploy,
  compose = false,
  composeTargets = {},
  container,
}: {
  project: string
  service: string
  containers: ContainerRow[]
  canDeploy: boolean
  compose?: boolean
  composeTargets?: Record<string, string>
  container?: string
}) {
  const prefix = `${container ?? `kloud-${project}-${service}`}-`
  const { confirm: confirmAction, confirmationDialog } = useConfirmation()
  const base = `/projects/${project}/services/${service}/listeners`
  const [refresh, setRefresh] = useState(0),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const { data, error: loadError } = usePolling<Listener[]>(base, refresh)
  const [editing, setEditing] = useState<Listener | null>(null)
  const [adding, setAdding] = useState(false)
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    const form = new FormData(event.currentTarget)
    const target =
      containers.length === 1
        ? containers[0]
        : containers.find(
            (c) => `${c.connector_id}:${c.data.name}` === form.get('target'),
          )
    try {
      if (!target) throw new Error('Choose what to open')
      const sources = String(form.get('sources') || '')
        .split(/[\s,]+/)
        .filter(Boolean)
      const config = {
        protocol: form.get('protocol'),
        bind_address: form.get('bind_address'),
        port: Number(form.get('port')),
        target_port: Number(form.get('target_port')),
        network: String(form.get('network') || '') || undefined,
        container: target.data.name,
        // Follows the service when a deployment replaces its container.
        compose_service: compose
          ? (Object.entries(composeTargets).find(
              ([, name]) => name === target.data.name,
            )?.[0] ??
            (target.data.name.startsWith(prefix)
              ? target.data.name.slice(prefix.length).replace(/-\d+$/, '')
              : undefined))
          : undefined,
        sources,
        enabled: true,
        application_protocol: editing?.config.application_protocol ?? 'generic',
      }
      await api(`${base}/${editing?.id ?? crypto.randomUUID()}`, 'PUT', {
        connector_id: target.connector_id,
        config,
      })
      setEditing(null)
      setAdding(false)
      setRefresh((n) => n + 1)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not open the port')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Section
      title="Ports"
      description="For game servers and anything else that is not a website."
      action={
        canDeploy &&
        !adding && (
          <Button onClick={() => setAdding(true)}>
            <Plus aria-hidden="true" />
            Open a port
          </Button>
        )
      }
    >
      {confirmationDialog}
      <ErrorMessage message={error || loadError} />
      {!!data?.length && (
        <RowList>
          {data.map((listener) => {
            const { config } = listener
            const live =
              listener.applied &&
              listener.reported &&
              Date.now() - Date.parse(listener.reported) < 20000
            const host = containers.find(
              (item) => item.connector_id === listener.connector_id,
            )?.connector_name
            return (
              <Row
                key={listener.id}
                title={`Port ${config.port} (${config.protocol.toUpperCase()})`}
                detail={
                  <>
                    {host ? `On ${host}, to` : 'To'} port {config.target_port}{' '}
                    of {config.container}. Open to{' '}
                    {config.sources.length
                      ? config.sources.join(', ')
                      : 'everyone'}
                    .
                    {listener.error && (
                      <span className="block text-status-danger">
                        {listener.error}
                      </span>
                    )}
                  </>
                }
              >
                <StateMark
                  state={
                    listener.error
                      ? 'failed'
                      : !config.enabled
                        ? 'stopped'
                        : live
                          ? 'running'
                          : 'deploying'
                  }
                  label={
                    listener.error
                      ? 'Not working'
                      : !config.enabled
                        ? 'Closed'
                        : live
                          ? 'Open'
                          : 'Being set up'
                  }
                />
                {canDeploy && (
                  <>
                    <Button
                      disabled={busy}
                      onClick={() => {
                        setEditing(listener)
                        setAdding(true)
                      }}
                    >
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      disabled={busy}
                      aria-label={`Close port ${config.port}`}
                      title="Close"
                      onClick={async () => {
                        if (
                          !(await confirmAction({
                            title: `Close port ${config.port}?`,
                            description:
                              'Nobody can connect through it any more. The app keeps running.',
                            actionLabel: 'Close port',
                            variant: 'destructive',
                          }))
                        )
                          return
                        setBusy(true)
                        try {
                          await api(`${base}/${listener.id}`, 'DELETE')
                          setRefresh((n) => n + 1)
                        } catch (e) {
                          setError(
                            e instanceof Error
                              ? e.message
                              : 'Could not close the port',
                          )
                        } finally {
                          setBusy(false)
                        }
                      }}
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  </>
                )}
              </Row>
            )
          })}
        </RowList>
      )}
      {data && !data.length && !adding && (
        <Card className="text-[13px] text-muted-foreground">
          No ports are open. Domains do not need one.
        </Card>
      )}
      {canDeploy && adding && (
        <Card>
          <Form key={editing?.id ?? 'new'} onSubmit={save}>
            <FieldSet disabled={busy} className="flex flex-col gap-4">
              {containers.length > 1 && (
                <Field>
                  <FieldLabel>What to open</FieldLabel>
                  <SearchSelect
                    name="target"
                    required
                    defaultValue={
                      editing
                        ? `${editing.connector_id}:${editing.config.container}`
                        : ''
                    }
                  >
                    <option value="">Choose a container</option>
                    {containers.map((c) => (
                      <option
                        key={`${c.connector_id}/${c.container_id}`}
                        value={`${c.connector_id}:${c.data.name}`}
                      >
                        {c.data.name} on {c.connector_name}
                      </option>
                    ))}
                  </SearchSelect>
                </Field>
              )}
              <FieldGroup className="grid items-start gap-4 sm:grid-cols-3">
                <Field>
                  <FieldLabel>Public port</FieldLabel>
                  <Input
                    name="port"
                    type="number"
                    min={1024}
                    max={65535}
                    required
                    placeholder="25565"
                    defaultValue={editing?.config.port}
                  />
                </Field>
                <Field>
                  <FieldLabel>Port of the app</FieldLabel>
                  <Input
                    name="target_port"
                    type="number"
                    min={1}
                    max={65535}
                    required
                    placeholder="25565"
                    defaultValue={editing?.config.target_port}
                  />
                </Field>
                <Field>
                  <FieldLabel>Protocol</FieldLabel>
                  <SearchSelect
                    name="protocol"
                    defaultValue={editing?.config.protocol ?? 'tcp'}
                  >
                    <option value="tcp">TCP</option>
                    <option value="udp">UDP</option>
                  </SearchSelect>
                </Field>
              </FieldGroup>
              <CollapsibleSection title="More options">
                <Field>
                  <FieldLabel>Who may connect</FieldLabel>
                  <Textarea
                    name="sources"
                    rows={2}
                    defaultValue={editing?.config.sources.join('\n') ?? ''}
                    placeholder="Everyone"
                  />
                  <FieldDescription>
                    One address range per line, such as 203.0.113.7/32. Empty
                    means everyone.
                  </FieldDescription>
                </Field>
                <FieldGroup className="grid items-start gap-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel>Address of the server</FieldLabel>
                    <Input
                      name="bind_address"
                      required
                      defaultValue={editing?.config.bind_address ?? '0.0.0.0'}
                    />
                    <FieldDescription>
                      0.0.0.0 means every IPv4 address it has, :: every IPv6
                      address.
                    </FieldDescription>
                  </Field>
                  <Field>
                    <FieldLabel>Docker network</FieldLabel>
                    <Input
                      name="network"
                      placeholder="Chosen for you"
                      defaultValue={editing?.config.network}
                    />
                  </Field>
                </FieldGroup>
              </CollapsibleSection>
              <div className="flex flex-wrap gap-2">
                <Button variant="primary">
                  {editing ? 'Save' : 'Open port'}
                </Button>
                <Button
                  type="button"
                  onClick={() => {
                    setEditing(null)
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
      )}
    </Section>
  )
}
