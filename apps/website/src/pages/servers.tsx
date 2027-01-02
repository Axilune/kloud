import { Link } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import { useState, type FormEvent, type ReactNode } from 'react'
import { imageTag } from '@kloud/protocol/version'
import {
  api,
  hasServer,
  isOperator,
  type Connector,
  type Organization,
} from '../api'
import { bytes, ErrorMessage, useLive } from '../components'
import { connectorSetup } from '../components/connector-token'
import { CopyButton } from '../components/copy-button'
import { Meter } from '../components/meter'
import { StateMark } from '../components/state-mark'
import { Card, TableCard } from '../components/ui/card'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { Button, Input } from '../components/ui/controls'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../components/ui/dialog'
import { Field, FieldLabel } from '../components/ui/field'
import { Form } from '../components/ui/form'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table'
import { useKloudVersion } from '../kloud-version'
import { Nothing, Page, Section } from '../page'
import { effectiveAddresses } from '../server-addresses'
import { ServerState } from '../server-state'
import {
  part,
  percent,
  serverMetricsPath,
  tight,
  type Metrics,
  type ServerNow,
} from '../server-usage'
import { useAction } from '../use-action'
import { ago, ownSpace, useWorkspace } from '../workspace'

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
  const { user, list, space } = useWorkspace()
  const [turn, setTurn] = useState(0),
    [adding, setAdding] = useState(connect === 'command')
  const { data, error } = useLive<Connector[]>('/connectors', turn)
  const { data: metrics } = useLive<Metrics>(
    serverMetricsPath('hour', space, user),
  )
  const manage = hasServer(user, 'connectors.manage')
  const label = (
    <>
      <Plus aria-hidden="true" />
      Connect a server
    </>
  )
  const usage = new Map(
    metrics?.servers?.map((item) => [item.id, item.away ? null : item.now]),
  )
  const spaceOf = new Map(
    list?.projects.map((item) => [item.slug, item.space ?? ownSpace]),
  )
  const connected = data?.filter((item) => !item.stale).length ?? 0
  const free = (data ?? [])
    .flatMap((server) => {
      const now = usage.get(server.id)
      return now && !server.stale
        ? [
            {
              server,
              memory: now.memory_total - (now.memory ?? 0),
              disk: now.disk_total - (now.disk ?? 0),
              now,
            },
          ]
        : []
    })
    .sort((a, b) => b.memory - a.memory)
  return (
    <Page
      title="Servers"
      lead={
        !!data?.length &&
        `${connected === data.length ? connected : `${connected} of ${data.length}`} connected.${
          connected > 1
            ? ' Your apps can go on any of them.'
            : connected
              ? ' Your apps run on it.'
              : ''
        }`
      }
      actions={
        // Only whoever runs Kloud can hand it the login of a server.
        manage &&
        (isOperator(user) ? (
          <Button asChild variant="primary">
            <Link to="/servers/add">{label}</Link>
          </Button>
        ) : (
          <Button variant="primary" onClick={() => setAdding(true)}>
            {label}
          </Button>
        ))
      }
      error={error}
    >
      {data && !data.length && (
        <Nothing title="No servers yet">
          <p className="max-w-[56ch] text-[13px] text-muted-foreground">
            A server is any Linux machine with Docker, in the cloud or at home.
            Your apps run on it.
          </p>
        </Nothing>
      )}
      {!!data?.length && (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(290px,100%),1fr))] gap-5">
          {data.map((server) => {
            const counts = new Map<string, number>()
            for (const app of list?.apps ?? [])
              if (app.servers.includes(server.name)) {
                const id = spaceOf.get(app.project) ?? ownSpace
                counts.set(id, (counts.get(id) ?? 0) + 1)
              }
            return (
              <ServerCard
                key={server.id}
                server={server}
                now={usage.get(server.id)}
                apps={counts.get(space) ?? 0}
                elsewhere={[...counts]
                  .filter(([id]) => id !== space)
                  .map(([id, count]) => ({
                    count,
                    space:
                      id === ownSpace
                        ? (list?.own_name ?? 'Root Space')
                        : (list?.spaces.find((item) => item.id === id)?.name ??
                          'another space'),
                  }))}
              >
                {!server.seen && manage && (
                  <RemoveWaiting
                    server={server}
                    onRemoved={() => setTurn((n) => n + 1)}
                  />
                )}
              </ServerCard>
            )
          })}
        </div>
      )}
      {free.length > 1 && (
        <Section
          title="Room for more"
          description="Where a new app fits best, by what is free right now."
        >
          <TableCard>
            <Table aria-label="Room for more">
              <TableHeader>
                <TableRow>
                  <TableHead>Server</TableHead>
                  <TableHead>Free memory</TableHead>
                  <TableHead>Free storage</TableHead>
                  <TableHead>Visitors can reach it</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {free.map(({ server, memory, disk, now }) => {
                  const address = effectiveAddresses(server)
                  return (
                    <TableRow key={server.id}>
                      <TableCell className="font-semibold">
                        {server.name}
                      </TableCell>
                      <TableCell>{bytes(memory)}</TableCell>
                      <TableCell
                        className={
                          tight(now.disk ?? 0, now.disk_total)
                            ? 'text-status-warning'
                            : undefined
                        }
                      >
                        {bytes(disk)}
                      </TableCell>
                      <TableCell className="min-w-[220px] whitespace-normal text-muted-foreground">
                        {!server.capabilities.includes('proxy')
                          ? 'Not directly, only through another server or a tunnel'
                          : address.ipv4 || address.ipv6
                            ? `At ${address.ipv4 || address.ipv6}, if ports 80 and 443 are open`
                            : 'No public address known'}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </TableCard>
        </Section>
      )}
      <ConnectServer
        open={adding}
        folder={folder}
        onClose={() => setAdding(false)}
        onAdded={() => setTurn((n) => n + 1)}
      />
    </Page>
  )
}

function ServerCard({
  server,
  now,
  apps,
  elsewhere,
  children,
}: {
  server: Connector
  /** Missing when it is not measured, or not for this person to see. */
  now?: ServerNow | null
  apps: number
  elsewhere: { count: number; space: string }[]
  children?: ReactNode
}) {
  const address = effectiveAddresses(server)
  return (
    <Card className="relative gap-3.5 hover:border-control-hover">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <h2 className="min-w-0 text-base break-words">
            {/* The whole card leads to the server. */}
            <Link
              to="/servers/$serverId"
              params={{ serverId: server.id }}
              className="after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50"
            >
              {server.name}
            </Link>
          </h2>
          <ServerState server={server} now={now} />
        </div>
        <p className="mt-0.5 text-[13px] text-muted-foreground">
          {[
            address.ipv4 || address.ipv6 || server.host,
            now && `${now.cores} ${now.cores === 1 ? 'core' : 'cores'}`,
            server.stale && !!server.seen && `last seen ${ago(server.seen)}`,
          ]
            .filter(Boolean)
            .join(', ') || 'Not connected yet'}
        </p>
      </div>
      {now && !server.stale && (
        <div className="flex flex-col gap-3">
          <Use
            label="Processor"
            text={percent(now.cpu ?? 0)}
            value={now.cpu ?? 0}
            limit={100}
          />
          <Use
            label="Memory"
            text={part(now.memory ?? 0, now.memory_total)}
            value={now.memory ?? 0}
            limit={now.memory_total}
          />
          <Use
            label="Storage"
            text={part(now.disk ?? 0, now.disk_total)}
            value={now.disk ?? 0}
            limit={now.disk_total}
          />
        </div>
      )}
      {children && <div className="relative z-10">{children}</div>}
      <p className="mt-auto border-t border-border pt-3 text-[13px] text-muted-foreground">
        {apps ? `${apps} ${apps === 1 ? 'app' : 'apps'}` : 'No apps'}
        {elsewhere.length === 1
          ? `, and ${elsewhere[0]!.count} in ${elsewhere[0]!.space}`
          : elsewhere.length > 1 &&
            `, and ${elsewhere.reduce((sum, item) => sum + item.count, 0)} in other spaces`}
        {server.runs_kloud && ', and Kloud itself'}
      </p>
    </Card>
  )
}
function Use({
  label,
  text,
  value,
  limit,
}: {
  label: string
  text: string
  value: number
  limit: number
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex justify-between gap-3 text-[13px]">
        <span className="text-muted-foreground">{label}</span>
        <span
          className={tight(value, limit) ? 'text-status-warning' : undefined}
        >
          {text}
        </span>
      </div>
      <Meter label={label} text={text} value={value} limit={limit} />
    </div>
  )
}

/** Gives one command to paste, and says when the server has connected. */
function ConnectServer({
  open,
  folder,
  onClose,
  onAdded,
}: {
  open: boolean
  folder?: string
  onClose: () => void
  onAdded: () => void
}) {
  const [made, setMade] = useState<{ id: string; token: string }>(),
    [failed, setFailed] = useState('')
  const { busy, error, run } = useAction(onAdded)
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
        {!made ? (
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
