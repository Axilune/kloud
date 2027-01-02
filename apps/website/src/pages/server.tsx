import { Link, useNavigate } from '@tanstack/react-router'
import { Check, Copy, Ellipsis, KeyRound, Trash2, X } from 'lucide-react'
import { useState } from 'react'
import type { SpaceLimits } from '@kloud/protocol/spaces'
import {
  api,
  canBrowseConnectorResources,
  hasConnector,
  hasServer,
  isOperator,
  type Connector,
  type Project,
} from '../api'
import { ServerSwitcher } from '../app-switcher'
import { bytes, ErrorMessage, useLive } from '../components'
import { HostTerminal } from '../components/connector-controls'
import { ConnectorToken } from '../components/connector-token'
import { Meter } from '../components/meter'
import { SettingRow } from '../components/setting-row'
import { stateLabel, StateMark } from '../components/state-mark'
import { TimeChart } from '../components/time-chart'
import { Card, TableCard } from '../components/ui/card'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { Button } from '../components/ui/controls'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table'
import { ServerContainers } from '../compute'
import { ConnectorUpdateControls } from '../connector-update-controls'
import { copyText } from '../copy-text'
import { activeTab, Columns, Facts, Page, Section } from '../page'
import { Pm2Page } from '../pm2'
import { effectiveAddresses, ServerAddressDetails } from '../server-addresses'
import { connectorVersion, ServerState, serverState } from '../server-state'
import {
  percent,
  serverMetricsPath,
  spans,
  type Metrics,
  type Range,
} from '../server-usage'
import { useAction } from '../use-action'
import { ago, appHref, useWorkspace } from '../workspace'
import { RangeToggle } from './metrics'
import { WayIn } from './server-access'
import { ServerStorage } from './usage'

export function ServerPage({
  initial,
  projects,
  tab: wanted,
}: {
  initial: Connector
  projects: Project[]
  tab?: string
}) {
  const { user } = useWorkspace()
  const navigate = useNavigate()
  const [turn, setTurn] = useState(0),
    [token, setToken] = useState('')
  const refresh = () => setTurn((n) => n + 1)
  const { data, error } = useLive<Connector>(`/connectors/${initial.id}`, turn)
  const { data: servers } = useLive<Connector[]>('/connectors', turn)
  const action = useAction(refresh)
  const { confirm, confirmationDialog } = useConfirmation()
  const server = data ?? initial
  const manage = hasConnector(user, 'connectors.manage', server.id)
  // Taking a server out of Kloud is up to whoever manages all of them.
  const owner = hasServer(user, 'connectors.manage')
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
  const addresses = effectiveAddresses(server)
  const address = addresses.ipv4 || addresses.ipv6
  const rotate = async () => {
    if (
      await confirm({
        title: `Make a new token for ${server.name}?`,
        description:
          'The token it has stops working and the server disconnects. To connect it again, put the new one in CONNECTOR_TOKEN on the server and recreate the connector.',
        actionLabel: 'Make a new token',
        variant: 'destructive',
      })
    )
      void action.run('rotate', async () => {
        const result = await api<{ token: string }>(
          `/admin/connectors/${server.id}/rotate`,
          'POST',
        )
        setToken(result.token)
      })
  }
  const remove = async () => {
    if (
      await confirm({
        title: `Remove ${server.name}?`,
        description:
          'Kloud disconnects it and its token stops working for good. This cannot be undone. What runs on the server keeps running.',
        actionLabel: 'Remove server',
        variant: 'destructive',
      })
    )
      void action.run('remove', async () => {
        await api(`/admin/connectors/${server.id}`, 'PUT', {
          discovery: server.discovery,
          revoked: true,
        })
        await navigate({ to: '/servers' })
      })
  }
  return (
    <Page
      title={server.name}
      crumbs={[{ label: 'Servers', to: '/servers' }]}
      switcher={
        <ServerSwitcher
          title={server.name}
          current={server.id}
          tab={wanted}
          servers={(servers ?? []).map((item) => ({
            id: item.id,
            name: item.name,
            state: serverState(item).state,
          }))}
        />
      }
      status={<ServerState server={server} />}
      lead={[
        address && `${address}.`,
        server.runs_kloud && 'Kloud itself runs here.',
        server.stale && !!server.seen && `Last seen ${ago(server.seen)}.`,
      ]
        .filter(Boolean)
        .join(' ')}
      actions={
        <>
          {manage && <HostTerminal server={server} />}
          {(!!address || owner) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="icon" aria-label="More actions" title="More">
                  <Ellipsis aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                {!!address && (
                  <DropdownMenuItem
                    onSelect={() =>
                      void action.run('copy', () => copyText(address))
                    }
                  >
                    <Copy aria-hidden="true" />
                    Copy the address
                  </DropdownMenuItem>
                )}
                {owner && (
                  <>
                    <DropdownMenuItem onSelect={() => void rotate()}>
                      <KeyRound aria-hidden="true" />
                      Make a new token
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      variant="destructive"
                      onSelect={() => void remove()}
                    >
                      <Trash2 aria-hidden="true" />
                      Remove this server
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </>
      }
      tabs={tabs}
      tab={tab}
      error={error}
    >
      {confirmationDialog}
      {action.error && <ErrorMessage message={action.error} />}
      {token && (
        <ConnectorToken
          key={token}
          token={token}
          rotated
          onDismiss={() => setToken('')}
        />
      )}
      {tab === 'overview' && <Overview server={server} browse={browse} />}
      {tab === 'containers' && (
        <ServerContainers user={user} projects={projects} server={server} />
      )}
      {tab === 'pm2' && (
        <Pm2Page user={user} projects={projects} connector={server} />
      )}
      {tab === 'storage' && (
        <ServerStorage server={server.id} editable={manage} />
      )}
      {tab === 'settings' && (
        <Columns
          side={
            <>
              <ConnectorUpdateControls
                connector={server}
                user={user}
                onSaved={refresh}
              />
              {user.admin && <Managers server={server} />}
              {owner && (
                <div className="flex flex-col items-start gap-2">
                  <Button
                    disabled={!!action.busy}
                    onClick={() => void rotate()}
                  >
                    Make a new token
                  </Button>
                  <Button
                    variant="destructive"
                    disabled={!!action.busy}
                    onClick={() => void remove()}
                  >
                    Remove this server
                  </Button>
                </div>
              )}
            </>
          }
        >
          <ServerAddressDetails
            server={server}
            editable={manage}
            onSaved={refresh}
          />
          <Section title="Containers">
            <Card>
              <SettingRow
                title="Show containers Kloud did not deploy"
                detail="You can then see them under Containers, and give them to a project."
                checked={server.discovery}
                disabled={server.revoked || !!action.busy}
                onChange={(discovery) =>
                  void action.run('discovery', () =>
                    api(`/admin/connectors/${server.id}`, 'PUT', {
                      discovery,
                      revoked: false,
                    }),
                  )
                }
              />
            </Card>
          </Section>
          {isOperator(user) && <WayIn server={server} />}
        </Columns>
      )}
    </Page>
  )
}

/** Besides the people who manage all servers, a space can manage some. */
function Managers({ server }: { server: Connector }) {
  const { data } = useLive<{
    spaces: {
      id: string
      name: string
      limits: SpaceLimits
      members: { id: string; name: string }[]
    }[]
  }>('/spaces')
  const spaces =
    data?.spaces?.filter(
      (item) => item.limits.admin && item.limits.servers.includes(server.id),
    ) ?? []
  return (
    <Card>
      <h2>Who manages it</h2>
      <p className="text-[13px] text-muted-foreground">
        Everyone who manages Kloud.
        {data &&
          (spaces.length
            ? ' These people manage it too:'
            : ' Nobody has only this server.')}
      </p>
      {!!spaces.length && (
        <Facts
          items={spaces.map(
            (item) =>
              [
                item.name,
                item.members.map((member) => member.name).join(', ') ||
                  'Nobody yet',
              ] as const,
          )}
        />
      )}
      <Button asChild className="self-start">
        <Link to="/people">Let someone manage it</Link>
      </Button>
    </Card>
  )
}

const abilities = [
  ['deploy', 'Run and build apps'],
  ['proxy', 'Receive visitors'],
  ['postgres', 'Run databases'],
  ['mesh-v1', 'Private network'],
  ['pm2', 'PM2 apps'],
] as const
const periods: Record<Range, string> = {
  hour: 'Last hour',
  day: 'Last day',
  month: 'Last 30 days',
}

function Overview({ server, browse }: { server: Connector; browse: boolean }) {
  const { user, list, space } = useWorkspace()
  const [range, setRange] = useState<Range>('day')
  const { data } = useLive<Metrics>(serverMetricsPath(range, space, user))
  const now = data?.servers?.find((item) => item.id === server.id)?.now
  const history = data?.history.filter((row) => row.server === server.id) ?? []
  const addresses = effectiveAddresses(server)
  const apps = (list?.apps ?? [])
    .filter((app) => app.servers.includes(server.name))
    .sort((a, b) => (b.memory ?? -1) - (a.memory ?? -1))
  // Kloud itself, and containers that it did not deploy.
  const others = (data?.servers ? data.apps : []).filter(
    (item) => !item.app && item.server === server.name,
  )
  const sum = (pick: (item: (typeof others)[number]) => number | null) =>
    others.reduce((total, item) => total + (pick(item) ?? 0), 0)
  const to = Date.now()
  const memoryCell = (name: string, memory: number | null) => (
    <TableCell className="min-w-[150px]">
      {memory === null ? (
        '—'
      ) : (
        <>
          {bytes(memory)}
          {!!now && (
            <Meter
              className="mt-1.5"
              label={`Memory of ${name}`}
              text={`${bytes(memory)} of ${bytes(now.memory_total)}`}
              value={memory}
              limit={now.memory_total}
            />
          )}
        </>
      )}
    </TableCell>
  )
  // Apps count in percent of one core, and this is about the whole server.
  const processor = (cpu: number | null) =>
    cpu === null ? '—' : now ? percent(cpu / now.cores) : percent(cpu)
  return (
    <Columns
      side={
        <>
          <Card>
            <h2>About this server</h2>
            <Facts
              items={[
                ['Machine', server.host ?? 'Not connected yet'],
                !!now && [
                  'Size',
                  `${now.cores} ${now.cores === 1 ? 'core' : 'cores'}, ${bytes(now.memory_total)}`,
                ],
                [
                  'Public address',
                  [addresses.ipv4, addresses.ipv6].filter(Boolean).join(', ') ||
                    'Not known',
                ],
                ['Last seen', server.seen ? ago(server.seen) : 'Never'],
                !!server.agent_status && [
                  'Connector',
                  connectorVersion(server.agent_status.version),
                ],
                !!server.seen && [
                  'Connection',
                  server.capabilities.includes('link-pq')
                    ? 'TLS, post-quantum'
                    : server.capabilities.includes('link-tls')
                      ? 'TLS, not post-quantum'
                      : 'Not encrypted, or an older connector',
                ],
                [
                  'Other containers',
                  server.discovery ? 'Shown in Kloud' : 'Hidden',
                ],
              ]}
            />
          </Card>
          {!!server.seen && (
            <Card>
              <h2>It can</h2>
              <ul className="m-0 flex list-none flex-col gap-2 p-0 text-[13px]">
                {abilities.map(([id, label]) => {
                  const on = server.capabilities.includes(id)
                  const Icon = on ? Check : X
                  return (
                    <li
                      key={id}
                      className={`flex items-center gap-2 ${on ? '' : 'text-dim'}`}
                    >
                      <Icon
                        aria-label={on ? 'Yes:' : 'No:'}
                        className={`size-3.5 shrink-0 ${on ? 'text-status-success' : ''}`}
                      />
                      {label}
                    </li>
                  )
                })}
              </ul>
            </Card>
          )}
        </>
      }
    >
      {(!data || !!data.servers) && !!server.seen && (
        <Section
          title={periods[range]}
          action={<RangeToggle value={range} onChange={setRange} />}
        >
          <Card>
            {data && !now ? (
              <p className="text-[13px] text-dim">
                {server.stale
                  ? 'Nothing was measured while it is not connected.'
                  : 'Update the connector on this server to measure it.'}
              </p>
            ) : (
              <TimeChart
                label="Memory and processor"
                className="h-[190px]"
                from={to - spans[range] * 1000}
                to={to}
                step={data?.step ?? 60}
                limit={100}
                format={percent}
                lines={[
                  {
                    name: 'Memory',
                    points: history.map((row) => ({
                      at: row.at,
                      value:
                        row.memory === null || !now
                          ? null
                          : (row.memory / now.memory_total) * 100,
                    })),
                  },
                  {
                    name: 'Processor',
                    points: history.map((row) => ({
                      at: row.at,
                      value: row.cpu,
                    })),
                  },
                ]}
              />
            )}
          </Card>
        </Section>
      )}
      <Section title="Apps here">
        {apps.length || others.length ? (
          <TableCard>
            <Table aria-label="Apps here">
              <TableHeader>
                <TableRow>
                  <TableHead>App</TableHead>
                  <TableHead>Memory</TableHead>
                  <TableHead>Processor</TableHead>
                  <TableHead>State</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {apps.map((app) => (
                  <TableRow key={`${app.project}/${app.type}/${app.slug}`}>
                    <TableCell className="min-w-[160px] whitespace-normal">
                      <Link
                        to={appHref(app)}
                        className="font-semibold hover:underline"
                      >
                        {app.name}
                      </Link>
                      <div className="text-[12.5px] text-dim">{app.kind}</div>
                    </TableCell>
                    {memoryCell(app.name, app.memory)}
                    <TableCell>{processor(app.cpu)}</TableCell>
                    <TableCell>
                      <StateMark
                        state={app.state}
                        label={stateLabel(app.state)}
                      />
                    </TableCell>
                  </TableRow>
                ))}
                {!!others.length && (
                  <TableRow>
                    <TableCell className="min-w-[160px] whitespace-normal">
                      <div className="font-semibold">
                        {server.runs_kloud
                          ? 'Kloud itself and other containers'
                          : 'Other containers'}
                      </div>
                      {browse && (
                        <Link
                          to="."
                          search={{ tab: 'containers' } as never}
                          className="text-[12.5px] text-primary hover:text-link-hover"
                        >
                          {others.length}{' '}
                          {others.length === 1 ? 'container' : 'containers'}
                        </Link>
                      )}
                    </TableCell>
                    {memoryCell(
                      'other containers',
                      sum((item) => item.memory),
                    )}
                    <TableCell>{processor(sum((item) => item.cpu))}</TableCell>
                    <TableCell />
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </TableCard>
        ) : (
          <p className="text-[13px] text-dim">None on this server yet.</p>
        )}
      </Section>
    </Columns>
  )
}
