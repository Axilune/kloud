import { Link, useNavigate } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import {
  api,
  canBrowseConnectorResources,
  hasConnector,
  hasServer,
  isOperator,
  type Connector,
  type Organization,
  type Project,
} from '../api'
import { ErrorMessage, useLive } from '../components'
import { imageTag } from '@kloud/protocol/version'
import { connectorSetup, ConnectorToken } from '../components/connector-token'
import { ConnectorControls } from '../components/connector-controls'
import { CopyButton } from '../components/copy-button'
import { StateMark } from '../components/state-mark'
import { Card } from '../components/ui/card'
import { Button, Input } from '../components/ui/controls'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../components/ui/dialog'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { Field, FieldLabel } from '../components/ui/field'
import { Form } from '../components/ui/form'
import { Compute } from '../compute'
import { ConnectorUpdateControls } from '../connector-update-controls'
import { activeTab, Facts, Nothing, Page, Row, RowList, Section } from '../page'
import { Pm2Page } from '../pm2'
import { effectiveAddresses, ServerAddressDetails } from '../server-addresses'
import { useKloudVersion } from '../kloud-version'
import { useAction } from '../use-action'
import { ago, appHref, useWorkspace } from '../workspace'
import { ServerStorage } from './usage'
import { WayIn } from './server-access'

function ServerState({ server }: { server: Connector }) {
  return (
    <StateMark
      state={!server.seen ? 'new' : server.stale ? 'unreachable' : 'running'}
      label={
        !server.seen ? 'Waiting for it' : server.stale ? 'Offline' : 'Online'
      }
    />
  )
}
/** For a server that was added but never connected, or not with its new token. */
function RemoveWaiting({
  server,
  onRemoved,
}: {
  server: Connector
  onRemoved: () => void
}) {
  const { confirm, confirmationDialog } = useConfirmation()
  const { busy, error, run } = useAction(onRemoved)
  return (
    <div className="flex flex-col items-start gap-2">
      {confirmationDialog}
      <p className="text-[13px] text-muted-foreground">
        Its connector has not connected to Kloud yet.
      </p>
      <ErrorMessage message={error} />
      <Button
        disabled={!!busy}
        onClick={async () => {
          if (
            await confirm({
              title: `Remove ${server.name}?`,
              description:
                'Its secret stops working, so a connector that has it cannot connect any more. Nothing on the server itself is changed.',
              actionLabel: 'Remove server',
              variant: 'destructive',
            })
          )
            void run('remove', () =>
              api(`/admin/connectors/${server.id}`, 'PUT', {
                discovery: server.discovery,
                revoked: true,
              }),
            )
        }}
      >
        Remove server
      </Button>
    </div>
  )
}
export function ServersPage({
  connect,
  folder,
}: {
  /** Opens the window with the command right away. */
  connect?: string
  folder?: string
}) {
  const { user, apps } = useWorkspace()
  const [turn, setTurn] = useState(0),
    [adding, setAdding] = useState(connect === 'command')
  const { data, error } = useLive<Connector[]>('/connectors', turn)
  const manage = hasServer(user, 'connectors.manage')
  const add = manage && (
    <Button variant="primary" onClick={() => setAdding(true)}>
      <Plus aria-hidden="true" />
      Connect a server
    </Button>
  )
  return (
    <Page title="Servers" actions={add} error={error}>
      {data && !data.length && (
        <Nothing title="No servers yet">
          <p className="max-w-[56ch] text-[13px] text-muted-foreground">
            A server is any Linux machine with Docker, in the cloud or at home.
            Your apps run on it.
          </p>
        </Nothing>
      )}
      <div className="grid gap-4 desk:grid-cols-2">
        {data?.map((server) => {
          const address = effectiveAddresses(server)
          const count = apps.filter((app) =>
            app.servers.includes(server.name),
          ).length
          return (
            <Card key={server.id}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2>
                  <Link
                    to="/servers/$serverId"
                    params={{ serverId: server.id }}
                    className="hover:underline"
                  >
                    {server.name}
                  </Link>
                </h2>
                <ServerState server={server} />
              </div>
              <Facts
                items={[
                  ['Machine', server.host ?? 'Not connected yet'],
                  [
                    'Public address',
                    address.ipv4 || address.ipv6 || 'Not known',
                  ],
                  ['Apps of this space', String(count)],
                  !!server.agent_status && [
                    'Connector',
                    server.agent_status.version.replace(
                      /-source$/,
                      ', built from source',
                    ),
                  ],
                  server.stale &&
                    !!server.seen && ['Last seen', ago(server.seen)],
                ]}
              />
              {!server.seen && manage && (
                <RemoveWaiting
                  server={server}
                  onRemoved={() => setTurn((n) => n + 1)}
                />
              )}
            </Card>
          )
        })}
      </div>
      <ConnectServer
        open={adding}
        start={connect === 'command' ? 'command' : undefined}
        folder={folder}
        onClose={() => setAdding(false)}
        onAdded={() => setTurn((n) => n + 1)}
      />
    </Page>
  )
}

/** Gives one command to paste, and says when the server has connected. */
function ConnectServer({
  open,
  start,
  folder,
  onClose,
  onAdded,
}: {
  open: boolean
  start?: 'command'
  folder?: string
  onClose: () => void
  onAdded: () => void
}) {
  const [made, setMade] = useState<{ id: string; token: string }>(),
    [failed, setFailed] = useState('')
  const { busy, error, run } = useAction(onAdded)
  const { user } = useWorkspace()
  // Only whoever runs Kloud can hand it the login of a server.
  const ssh = isOperator(user)
  const [way, setWay] = useState<'command' | undefined>(start)
  const { data: organization } = useLive<Organization>(
    open ? '/organizations/current' : null,
  )
  const { data: server } = useLive<Connector>(
    made ? `/connectors/${made.id}` : null,
  )
  const connected = !!server?.seen
  const { now } = useKloudVersion()
  const command =
    made && organization
      ? connectorSetup(
          organization.api_url ?? `${location.origin}/api`,
          made.token,
          location.origin,
          now ? imageTag(now) : null,
          folder,
        )
      : ''
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const name = new FormData(event.currentTarget).get('name')
    void run('add', async () =>
      setMade(await api('/admin/connectors', 'POST', { name })),
    )
  }
  const close = () => {
    setMade(undefined)
    setWay(undefined)
    onClose()
  }
  return (
    <Dialog open={open} onOpenChange={(value) => !value && close()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogTitle>Connect a server</DialogTitle>
        <DialogDescription>
          It needs Linux with Docker and Docker Compose 2.23.1 or newer. No port
          has to be opened for the connection itself.
        </DialogDescription>
        {ssh && !way && !made ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Button
              asChild
              variant="choice"
              className="flex-col items-start gap-1 p-4"
            >
              <Link to="/servers/add">
                <span className="text-sm font-semibold">Log in over SSH</span>
                <span className="font-normal text-muted-foreground">
                  Kloud looks what the server has, and asks before every step.
                </span>
              </Link>
            </Button>
            <Button
              variant="choice"
              className="flex-col items-start gap-1 p-4 text-left"
              onClick={() => setWay('command')}
            >
              <span className="text-sm font-semibold">
                Run a command yourself
              </span>
              <span className="font-normal text-muted-foreground">
                You paste it on the server. Kloud never sees a login.
              </span>
            </Button>
          </div>
        ) : !made ? (
          <Form onSubmit={submit}>
            <Field>
              <FieldLabel>Name</FieldLabel>
              <Input
                name="name"
                required
                autoFocus
                maxLength={100}
                placeholder="Home server"
              />
            </Field>
            <ErrorMessage message={error} />
            <Button variant="primary" className="self-start" disabled={!!busy}>
              Continue
            </Button>
          </Form>
        ) : (
          <div className="flex min-w-0 flex-col gap-4">
            <p>Paste this into a terminal on the new server, as root:</p>
            <pre
              tabIndex={0}
              aria-label="Command for the new server"
              className="overflow-x-auto rounded-lg border border-border bg-rail p-4 font-mono text-[12.5px] leading-relaxed"
            >
              {command}
            </pre>
            <p className="text-[13px] text-muted-foreground">
              The command contains a secret that is shown only now. Anyone who
              has it can connect as this server.
            </p>
            <ErrorMessage message={failed} />
            <div className="flex flex-wrap items-center gap-3">
              <CopyButton
                variant={connected ? 'secondary' : 'primary'}
                text={command}
                label="Copy the command"
                onError={setFailed}
              >
                Copy
              </CopyButton>
              <span role="status">
                <StateMark
                  state={connected ? 'running' : 'deploying'}
                  label={connected ? 'Connected' : 'Waiting for the server'}
                />
              </span>
              <Button
                variant={connected ? 'primary' : 'ghost'}
                className="ml-auto"
                onClick={close}
              >
                Done
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function ServerPage({
  initial,
  projects,
  tab: wanted,
}: {
  initial: Connector
  projects: Project[]
  tab?: string
}) {
  const { user, apps } = useWorkspace()
  const navigate = useNavigate()
  const [turn, setTurn] = useState(0),
    [token, setToken] = useState('')
  const { data, error } = useLive<Connector>(`/connectors/${initial.id}`, turn)
  const action = useAction(() => setTurn((n) => n + 1))
  const server = data ?? initial
  const manage = hasConnector(user, 'connectors.manage', server.id)
  const browse = canBrowseConnectorResources(user, server.id)
  const tabs = [
    { id: 'overview', label: 'Overview' },
    ...(browse ? [{ id: 'containers', label: 'Containers' }] : []),
    ...(browse && server.capabilities.some((item) => item.startsWith('pm2'))
      ? [{ id: 'pm2', label: 'PM2' }]
      : []),
    ...(hasConnector(user, 'inventory.manage', server.id)
      ? [{ id: 'storage', label: 'Storage' }]
      : []),
    ...(manage ? [{ id: 'settings', label: 'Settings' }] : []),
  ]
  const tab = activeTab(tabs, wanted)
  const address = effectiveAddresses(server)
  const here = apps.filter((app) => app.servers.includes(server.name))
  return (
    <Page
      title={server.name}
      crumbs={[{ label: 'Servers', to: '/servers' }]}
      status={<ServerState server={server} />}
      tabs={tabs}
      tab={tab}
      error={error}
    >
      <ErrorMessage message={action.error} />
      {tab === 'overview' && (
        <>
          <Card>
            <h2>About this server</h2>
            <Facts
              items={[
                ['Machine', server.host ?? 'Not connected yet'],
                [
                  'Public address',
                  [address.ipv4, address.ipv6].filter(Boolean).join(', ') ||
                    'Not known',
                ],
                ['Last seen', server.seen ? ago(server.seen) : 'Never'],
                !!server.agent_status && [
                  'Connector version',
                  server.agent_status.version.replace(
                    /-source$/,
                    ', built from source',
                  ),
                ],
                !!server.seen && [
                  'Link to Kloud',
                  server.capabilities.includes('link-pq')
                    ? 'Encrypted, also against future quantum computers'
                    : server.capabilities.includes('link-tls')
                      ? 'Encrypted, without post-quantum protection'
                      : 'Not encrypted, or an older connector',
                ],
                [
                  'Other containers on it',
                  server.discovery ? 'Shown' : 'Hidden',
                ],
              ]}
            />
          </Card>
          <Section title="Apps of this space">
            {here.length ? (
              <RowList>
                {here.map((app) => (
                  <Row
                    key={`${app.project}/${app.type}/${app.slug}`}
                    title={
                      <Link to={appHref(app)} className="hover:underline">
                        {app.name}
                      </Link>
                    }
                    detail={app.kind}
                  >
                    <StateMark state={app.state} />
                  </Row>
                ))}
              </RowList>
            ) : (
              <p className="text-[13px] text-dim">None on this server yet.</p>
            )}
          </Section>
        </>
      )}
      {tab === 'containers' && (
        <Compute user={user} projects={projects} connector={server} />
      )}
      {tab === 'pm2' && (
        <Pm2Page user={user} projects={projects} connector={server} />
      )}
      {tab === 'storage' && (
        <ServerStorage server={server.id} editable={manage} />
      )}
      {tab === 'settings' && (
        <>
          <Card>
            <ServerAddressDetails
              key={JSON.stringify(server.dns_targets)}
              server={server}
              editable={manage}
              onSaved={() => setTurn((n) => n + 1)}
            />
          </Card>
          <Card>
            <ConnectorUpdateControls
              connector={server}
              user={user}
              onSaved={() => setTurn((n) => n + 1)}
            />
          </Card>
          {isOperator(user) && <WayIn server={server} />}
          <Card>
            <h2>Connection</h2>
            <ConnectorControls
              connector={server}
              owner={hasServer(user, 'connectors.manage')}
              action={(path, method, body) =>
                action.run('change', async () => {
                  const result = await api<{ token?: string }>(
                    path,
                    method,
                    body,
                  )
                  if (result.token) setToken(result.token)
                  if ((body as { revoked?: boolean } | undefined)?.revoked)
                    await navigate({ to: '/servers' })
                })
              }
            />
            {token && (
              <ConnectorToken
                key={token}
                token={token}
                rotated
                onDismiss={() => setToken('')}
              />
            )}
          </Card>
        </>
      )}
    </Page>
  )
}
