import { Link, useNavigate } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import type { SpaceLimits } from '@kloud/protocol/spaces'
import { cn } from '@/lib/utils'
import { api, hasServer, type Connector, type Project } from '../api'
import { bytes, ErrorMessage, useLive } from '../components'
import { Callout } from '../components/callout'
import { CopyButton } from '../components/copy-button'
import { Meter } from '../components/meter'
import { SettingRow } from '../components/setting-row'
import { StateIcon } from '../components/state-mark'
import { Card } from '../components/ui/card'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { Button, Checkbox, Input } from '../components/ui/controls'
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSet,
} from '../components/ui/field'
import { Form } from '../components/ui/form'
import { Switch } from '../components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '../components/ui/toggle-group'
import {
  Accounts,
  InviteButton,
  Team,
  type Account,
  type AccountTools,
  type Belongs,
} from '../components/users'
import {
  activeTab,
  Columns,
  Nothing,
  Page,
  Row,
  RowList,
  Section,
} from '../page'
import { useAction } from '../use-action'
import { ownSpace, useWorkspace } from '../workspace'
import { memory, type SpaceRow } from './space-usage'

export interface SpaceList {
  can_manage: boolean
  spaces: SpaceRow[]
}
export function PeoplePage({ tab }: { tab?: string }) {
  const { space } = useWorkspace()
  return space === ownSpace ? (
    <OwnPeople tab={tab} />
  ) : (
    <SpacePeople key={space} id={space} />
  )
}

/** One link for a new person, shown once. */
function Invitation({ url, sent }: { url: string; sent?: boolean }) {
  const [error, setError] = useState('')
  return (
    <Card role="status">
      <p>
        {sent
          ? 'The invitation was sent by email. You can also send this link yourself.'
          : 'Send this link to them. It works once, for 24 hours.'}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <code className="min-w-0 flex-1 text-[13px] break-all">{url}</code>
        <CopyButton
          variant="secondary"
          text={url}
          label="Copy the invitation link"
          onError={setError}
        >
          Copy link
        </CopyButton>
      </div>
      <ErrorMessage message={error} />
    </Card>
  )
}

/** Everything about accounts that a page with them needs. */
export function useAccounts() {
  const { user } = useWorkspace()
  const may = hasServer(user, 'users.manage')
  const [turn, setTurn] = useState(0),
    [invitation, setInvitation] = useState<{ url: string; sent?: boolean }>()
  const { busy, error, run } = useAction(() => setTurn((n) => n + 1))
  const { data: accounts, error: missing } = useLive<Account[]>(
    may ? '/admin/users' : null,
    turn,
  )
  const { data: projects } = useLive<Project[]>(may ? '/projects' : null)
  const spaces = useLive<SpaceList>('/spaces')
  const all = spaces.data?.can_manage ? spaces.data.spaces : undefined
  // Somebody with any right outside of their spaces belongs to the team.
  const belongs: Belongs | undefined =
    all &&
    ((account) => {
      const own = all.filter((space) =>
        space.members.some((member) => member.id === account.id),
      )
      const inside = new Set(
        own.flatMap((space) => space.projects.map((item) => item.slug)),
      )
      return account.admin ||
        account.capabilities?.length ||
        account.projects.some((slug) => !inside.has(slug))
        ? []
        : own.map((space) => space.name)
    })
  const tools: AccountTools = {
    current: user,
    projects: projects ?? [],
    error,
    action: (path, method, body) =>
      run('save', async () => {
        const made = await api<{ enrollmentUrl?: string; sent?: boolean }>(
          path,
          method,
          body,
        )
        setInvitation(
          made.enrollmentUrl
            ? { url: made.enrollmentUrl, sent: made.sent }
            : undefined,
        )
      }),
  }
  return {
    may,
    busy,
    accounts,
    belongs,
    tools,
    spaces: spaces.data?.spaces,
    error: missing,
    notice: (
      <>
        <ErrorMessage message={error} />
        {invitation && <Invitation {...invitation} />}
      </>
    ),
  }
}
/** Also shown under Manage Kloud. */
export function AllAccounts({
  from,
}: {
  from: ReturnType<typeof useAccounts>
}) {
  return (
    <div className="flex flex-col gap-4">
      <Accounts
        accounts={from.accounts}
        belongs={from.belongs}
        error={from.error}
        tools={from.tools}
      />
      <Card>
        <div>
          <h2>Turning an account off keeps everything it made</h2>
          <p className="mt-1 text-[13px] text-muted-foreground">
            Its apps keep running and its deployments stay in the history.
            Nobody can sign in with it here until you turn it on again.
          </p>
        </div>
      </Card>
    </div>
  )
}

export function SpaceCards({ spaces }: { spaces?: SpaceRow[] }) {
  const { choose, list } = useWorkspace()
  const navigate = useNavigate()
  if (!spaces) return null
  if (!spaces.length)
    return (
      <Nothing title="No spaces yet">
        <p className="max-w-[60ch] text-[13px] text-muted-foreground">
          A friend with a space hosts their own apps on your servers, with or
          without limits. They never see your apps.
        </p>
        <Button asChild>
          <Link to="/people/new-space">Create a space for a friend</Link>
        </Button>
      </Nothing>
    )
  return (
    <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(320px,100%),1fr))] gap-4 p-0">
      {spaces.map((space) => {
        const inside = new Set(space.projects.map((item) => item.slug))
        const apps =
          list?.apps.filter((item) => inside.has(item.project)).length ?? 0
        const { limits, used } = space
        const where = space.servers.map((item) => item.name).join(' and ')
        const text = `${memory(used.memory_mb)} of ${memory(limits.memory_mb)}`
        return (
          <Card key={space.id} asChild>
            <li>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-semibold break-words">{space.name}</h3>
                  <p className="mt-0.5 text-[13px] text-muted-foreground">
                    {apps
                      ? `${apps} app${apps === 1 ? '' : 's'}${where && ` on ${where}`}`
                      : 'No apps yet'}
                  </p>
                </div>
                <Button
                  size="sm"
                  aria-label={`Manage ${space.name}`}
                  onClick={() => {
                    choose(space.id)
                    void navigate({ to: '/people' })
                  }}
                >
                  Manage
                </Button>
              </div>
              {limits.trusted ? (
                <p className="text-[13px] text-muted-foreground">
                  Uses {memory(used.memory_mb)} of memory, without a limit
                </p>
              ) : (
                <div className="flex flex-col gap-2">
                  <div className="flex justify-between gap-3 text-[13px]">
                    <span>Memory</span>
                    <span className="text-muted-foreground">{text}</span>
                  </div>
                  <Meter
                    label={`Memory of ${space.name}`}
                    text={text}
                    value={used.memory_mb}
                    limit={limits.memory_mb}
                  />
                </div>
              )}
              <p className="mt-auto border-t border-border pt-3 text-[13px] text-muted-foreground">
                {limits.admin
                  ? `Manages ${where || 'its servers'}, with everything on it`
                  : limits.trusted
                    ? 'Trusted: no limits on what they use'
                    : 'Protected: only what you allowed'}
                {'. '}
                {space.members.map((item) => item.name).join(', ') ||
                  'Nobody is in it yet'}
                .
              </p>
            </li>
          </Card>
        )
      })}
    </ul>
  )
}

function OwnPeople({ tab: wanted }: { tab?: string }) {
  const { user, projects } = useWorkspace()
  const from = useAccounts()
  const spaces = hasServer(user, 'projects.manage')
  const managed = projects.filter((item) => item.can_manage && !item.standalone)
  const tabs = [
    ...(spaces || from.may ? [{ id: 'people', label: 'People' }] : []),
    { id: 'projects', label: 'Project access' },
    ...(from.may ? [{ id: 'accounts', label: 'Accounts' }] : []),
  ]
  const tab = activeTab(tabs, wanted)
  const team = from.accounts?.filter((item) => !from.belongs?.(item).length)
  return (
    <Page
      title="People"
      lead="Who can use this Kloud, and how much of it."
      tabs={tabs}
      tab={tab}
      actions={
        <>
          {spaces && tab !== 'accounts' && (
            <Button asChild>
              <Link to="/people/new-space">
                <Plus aria-hidden="true" />
                New space for a friend
              </Link>
            </Button>
          )}
          {from.may && <InviteButton {...from.tools} />}
        </>
      }
    >
      {from.notice}
      {tab === 'people' && (
        <>
          {from.may && (
            <Section
              title="Your team"
              description="They work on your projects."
            >
              <ErrorMessage message={from.error} />
              {team && <Team accounts={team} tools={from.tools} />}
            </Section>
          )}
          {spaces && (
            <Section
              title="Spaces of friends"
              description="They host their own apps on your servers, and never see yours."
            >
              <SpaceCards spaces={from.spaces} />
            </Section>
          )}
        </>
      )}
      {tab === 'accounts' && <AllAccounts from={from} />}
      {tab === 'projects' &&
        (managed.length ? (
          <Section
            title="One project at a time"
            description="To work together on one project, give someone access to only that project."
          >
            <RowList>
              {managed.map((item) => (
                <Row key={item.slug} title={item.name}>
                  <Button asChild size="sm">
                    <Link
                      to="/projects/$projectSlug"
                      params={{ projectSlug: item.slug }}
                      search={{ tab: 'access' }}
                    >
                      Who can use it
                    </Link>
                  </Button>
                </Row>
              ))}
            </RowList>
          </Section>
        ) : (
          <Nothing title="No projects to share yet" />
        ))}
    </Page>
  )
}

function SpacePeople({ id }: { id: string }) {
  const { spaceName, refresh: refreshWorkspace } = useWorkspace()
  const [turn, setTurn] = useState(0),
    [invitation, setInvitation] = useState<{ url: string; sent: boolean }>()
  const { data, error } = useLive<SpaceList>('/spaces', turn)
  const action = useAction(() => {
    setTurn((n) => n + 1)
    refreshWorkspace()
  })
  const { confirm, confirmationDialog } = useConfirmation()
  const space = data?.spaces.find((item) => item.id === id)
  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const person = String(new FormData(form).get('person')).trim()
    void action.run('add', async () => {
      const made = await invite(id, person)
      setInvitation(made)
      form.reset()
    })
  }
  return (
    <Page
      title={`People in ${spaceName}`}
      lead="Everyone here can change everything in this space, and nothing outside of it."
      error={error}
    >
      {confirmationDialog}
      <ErrorMessage message={action.error} />
      {space && (
        <>
          {space.members.length ? (
            <RowList>
              {space.members.map((member) => (
                <Row
                  key={member.id}
                  title={member.name}
                  detail={[
                    member.login,
                    member.pending
                      ? 'Invited, but has not accepted yet'
                      : member.disabled
                        ? 'This account is turned off'
                        : 'Manages everything in this space',
                  ]
                    .filter(Boolean)
                    .join(', ')}
                >
                  {data!.can_manage && member.pending && (
                    <Button
                      size="sm"
                      disabled={!!action.busy}
                      onClick={async () => {
                        if (
                          await confirm({
                            title: `Make a new invite link for ${member.name}?`,
                            description:
                              'The link that they have now stops working.',
                            actionLabel: 'New invite link',
                          })
                        )
                          void action.run('renew', async () =>
                            setInvitation(await invite(id, member.login!)),
                          )
                      }}
                    >
                      New invite link
                    </Button>
                  )}
                  {data!.can_manage && (
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={!!action.busy}
                      onClick={async () => {
                        if (
                          await confirm({
                            title: `Remove ${member.name}?`,
                            description:
                              'They lose access to this space. What they host keeps running.',
                            actionLabel: 'Remove',
                            variant: 'destructive',
                          })
                        )
                          void action.run('remove', () =>
                            api(`/spaces/${id}/members/${member.id}`, 'DELETE'),
                          )
                      }}
                    >
                      Remove
                    </Button>
                  )}
                </Row>
              ))}
            </RowList>
          ) : (
            <Nothing title="Nobody is in this space yet" />
          )}
          {invitation && <Invitation {...invitation} />}
          {data!.can_manage && (
            <Section
              title="Add someone"
              description="They get a link to choose a password, or use the account that they already have."
            >
              <Card>
                <Form onSubmit={add} layout="inline">
                  <Field className="w-sm max-w-full">
                    <FieldLabel>Email address</FieldLabel>
                    <Input name="person" required autoComplete="off" />
                  </Field>
                  <Button disabled={!!action.busy}>Add</Button>
                </Form>
              </Card>
            </Section>
          )}
        </>
      )}
    </Page>
  )
}
async function invite(space: string, person: string) {
  const made = await api<{ enrollmentUrl: string | null; sent: boolean }>(
    `/spaces/${space}/members`,
    'POST',
    { person },
  )
  return made.enrollmentUrl
    ? { url: made.enrollmentUrl, sent: made.sent }
    : undefined
}

const defaults: SpaceLimits = {
  trusted: false,
  all_servers: false,
  admin: false,
  servers: [],
  memory_mb: 2048,
  cpus: 2,
  domains: [],
  own_domains: true,
  ports: null,
}
/** Creates a space or changes its limits. */
export function SpaceForm({
  space,
  onSaved,
}: {
  space?: SpaceRow
  onSaved: (
    id: string,
    invitation?: { url: string; sent: boolean },
    problem?: string,
  ) => void
}) {
  const { user } = useWorkspace()
  const { data: servers } = useLive<Connector[]>('/connectors')
  const [name, setName] = useState(space?.name ?? ''),
    [person, setPerson] = useState(''),
    [limits, setLimits] = useState(space?.limits ?? defaults),
    [domains, setDomains] = useState((space?.limits.domains ?? []).join(', '))
  const { busy, error, run } = useAction()
  const set = (change: Partial<SpaceLimits>) =>
    setLimits({ ...limits, ...change })
  const { data: metrics } = useLive<{
    servers:
      | {
          id: string
          now: { memory: number | null; memory_total: number } | null
        }[]
      | null
  }>('/metrics?range=hour')
  const free = (id: string) => {
    const now = metrics?.servers?.find((item) => item.id === id)?.now
    return now && now.memory !== null
      ? `${bytes(Math.max(0, now.memory_total - now.memory))} of memory is free`
      : ''
  }
  const chosen = servers?.filter((item) => limits.servers.includes(item.id))
  const names = chosen?.map((item) => item.name).join(' and ')
  const suffixes = domains
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean)
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run('save', async () => {
      if (!limits.all_servers && !limits.servers.length)
        throw new Error('Choose at least one server that they can use.')
      const body = { name, limits: { ...limits, domains: suffixes } }
      if (space) {
        await api(`/spaces/${space.id}`, 'PUT', body)
        return onSaved(space.id)
      }
      const { id } = await api<{ id: string }>('/spaces', 'POST', body)
      const who = person.trim()
      try {
        onSaved(id, who ? await invite(id, who) : undefined)
      } catch (e) {
        // The space exists now, so the person is added from its own page.
        onSaved(
          id,
          undefined,
          `${who} was not added: ${e instanceof Error ? e.message : 'try again'}.`,
        )
      }
    })
  }
  const level = limits.admin ? 'manage' : limits.trusted ? 'trusted' : 'limits'
  const who = name.trim() || 'They'
  return (
    <form onSubmit={submit} className="min-w-0">
      <Columns
        side={
          <Section title="What this means">
            <Card className="gap-5">
              <Means title={`${who} can`} state="done">
                {[
                  'Host apps, sites and databases of their own',
                  ...(limits.trusted
                    ? [
                        limits.all_servers
                          ? 'Use all your servers, also ones you add later'
                          : `${limits.admin ? 'Use and manage' : 'Use'} ${names || 'the servers you choose'}`,
                        'Use as much memory and processor as they need',
                        'Use any address that is still free, and open ports',
                      ]
                    : [
                        `Use up to ${memory(limits.memory_mb)} of memory and ${limits.cpus} processor cores`,
                        ...(suffixes.length
                          ? [`Use addresses under ${suffixes.join(' and ')}`]
                          : []),
                        ...(limits.ports
                          ? [
                              `Open ports ${limits.ports.from} to ${limits.ports.to}`,
                            ]
                          : []),
                      ]),
                ]}
              </Means>
              <Means title={`${who} cannot`} state="stopped">
                {limits.admin
                  ? [
                      'See your other servers, or what runs on them',
                      'See your people, saved connections or the backups of Kloud',
                      'Connect or remove servers, or give anyone access to them',
                    ]
                  : [
                      'See your apps, logs, variables or servers',
                      'Reach your containers or the files of the server',
                      'Connect servers or invite others',
                      ...(limits.trusted || limits.ports
                        ? []
                        : ['Open ports to the internet']),
                    ]}
              </Means>
              <p className="border-t border-border pt-4 text-[13px] text-muted-foreground">
                Disk space has no limit. You can change all of this at any time;
                it applies from the next deployment on.
              </p>
            </Card>
            <ErrorMessage message={error} />
            <Button variant="primary" className="w-full" disabled={!!busy}>
              {busy ? 'Saving…' : space ? 'Save' : 'Create the space'}
            </Button>
          </Section>
        }
      >
        <FieldSet disabled={!!busy} className="flex flex-col gap-7">
          <Section title={space ? undefined : 'Who is it for?'}>
            <Card>
              <FieldGroup className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel>Name of the space</FieldLabel>
                  <Input
                    required
                    maxLength={100}
                    placeholder="Sam's space"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                  />
                </Field>
                {!space && (
                  <Field>
                    <FieldLabel>Email address</FieldLabel>
                    <Input
                      autoComplete="off"
                      placeholder="Optional, you can add them later"
                      value={person}
                      onChange={(event) => setPerson(event.target.value)}
                    />
                  </Field>
                )}
              </FieldGroup>
            </Card>
          </Section>
          <Section
            title="How much do you trust them?"
            description="Their apps always run in a closed box: no folders of the server, no extra rights, and no way to your apps or your home network."
          >
            <ToggleGroup
              type="single"
              spacing={2.5}
              aria-label="How much do you trust them?"
              className="grid w-full"
              value={level}
              onValueChange={(value) =>
                value &&
                set({
                  trusted: value !== 'limits',
                  admin: value === 'manage',
                  // Who manages servers gets only the ones that you choose.
                  all_servers: value === 'trusted' && limits.all_servers,
                })
              }
            >
              {levels
                .filter(
                  ([value]) => value !== 'manage' || user.admin || limits.admin,
                )
                .map(([value, title, detail]) => (
                  <ToggleGroupItem
                    key={value}
                    value={value}
                    className="h-auto items-start gap-3 px-4 py-3.5 text-left whitespace-normal"
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        'mt-0.5 grid size-4 place-items-center rounded-full border',
                        level === value ? 'border-primary' : 'border-control',
                      )}
                    >
                      {level === value && (
                        <span className="size-2 rounded-full bg-primary" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold">
                        {title}
                      </span>
                      <span className="mt-0.5 block text-[13px] leading-normal font-normal text-muted-foreground">
                        {detail}
                      </span>
                    </span>
                  </ToggleGroupItem>
                ))}
            </ToggleGroup>
            {limits.admin && (
              <Callout
                tone="warning"
                title="They can read everything on these servers"
              >
                <p>
                  That includes the variables, files and databases of your own
                  apps there, and visitors&apos; traffic that passes through on
                  its way to another server. Services that you share on the
                  private network can be reached from there too.
                </p>
                {chosen?.some((item) => item.runs_kloud) && (
                  <p className="mt-2 font-semibold text-foreground">
                    Kloud itself runs on{' '}
                    {chosen
                      .filter((item) => item.runs_kloud)
                      .map((item) => item.name)
                      .join(' and ')}
                    . Whoever manages that server can take over all of Kloud and
                    every server in it.
                  </p>
                )}
              </Callout>
            )}
          </Section>
          <Section title="What they can use">
            <Card className="gap-5">
              <div
                role="group"
                aria-label="Servers"
                className="flex flex-col gap-3"
              >
                <p className="text-sm font-medium">Servers</p>
                {level === 'trusted' && (
                  <Field orientation="horizontal">
                    <Switch
                      checked={limits.all_servers}
                      onCheckedChange={(all_servers) => set({ all_servers })}
                    />
                    <FieldLabel>
                      All of them, also ones you connect later
                    </FieldLabel>
                  </Field>
                )}
                {!limits.all_servers &&
                  servers?.map((server) => (
                    <Field key={server.id} orientation="horizontal">
                      <Checkbox
                        checked={limits.servers.includes(server.id)}
                        onCheckedChange={(on) =>
                          set({
                            servers: on
                              ? [...limits.servers, server.id]
                              : limits.servers.filter((id) => id !== server.id),
                          })
                        }
                      />
                      <FieldLabel>
                        {server.name}
                        {free(server.id) && (
                          <span className="font-normal text-dim">
                            {free(server.id)}
                          </span>
                        )}
                      </FieldLabel>
                    </Field>
                  ))}
                {servers && !servers.length && !limits.all_servers && (
                  <p className="text-[13px] text-muted-foreground">
                    Connect a server first.
                  </p>
                )}
              </div>
              {!limits.trusted && (
                <>
                  <FieldGroup className="grid gap-4 sm:grid-cols-2">
                    <Field>
                      <FieldLabel>Memory for all their apps (MB)</FieldLabel>
                      <Input
                        type="number"
                        required
                        min={64}
                        value={limits.memory_mb}
                        onChange={(event) =>
                          set({ memory_mb: Number(event.target.value) })
                        }
                      />
                    </Field>
                    <Field>
                      <FieldLabel>
                        Processor cores for all their apps
                      </FieldLabel>
                      <Input
                        type="number"
                        required
                        min={0.1}
                        step={0.1}
                        value={limits.cpus}
                        onChange={(event) =>
                          set({ cpus: Number(event.target.value) })
                        }
                      />
                    </Field>
                  </FieldGroup>
                  <Field>
                    <FieldLabel>Addresses under your domains</FieldLabel>
                    <Input
                      placeholder="Optional, such as sam.example.com"
                      autoComplete="off"
                      value={domains}
                      onChange={(event) => setDomains(event.target.value)}
                    />
                    <FieldDescription>
                      With sam.example.com they can use blog.sam.example.com,
                      and nothing else under example.com.
                    </FieldDescription>
                  </Field>
                  <SettingRow
                    title="They can use domains of their own"
                    detail="They add the DNS record themselves."
                    checked={limits.own_domains}
                    disabled={!!busy}
                    onChange={(own_domains) => set({ own_domains })}
                  />
                  <SettingRow
                    title="They can open ports"
                    detail="For example for games."
                    checked={!!limits.ports}
                    disabled={!!busy}
                    onChange={(on) =>
                      set({ ports: on ? { from: 30000, to: 30020 } : null })
                    }
                  />
                  {limits.ports && (
                    <FieldGroup className="grid max-w-md grid-cols-2 gap-4">
                      {(['from', 'to'] as const).map((side) => (
                        <Field key={side}>
                          <FieldLabel>
                            {side === 'from' ? 'First port' : 'Last port'}
                          </FieldLabel>
                          <Input
                            type="number"
                            required
                            min={1024}
                            max={65535}
                            value={limits.ports![side]}
                            onChange={(event) =>
                              set({
                                ports: {
                                  ...limits.ports!,
                                  [side]: Number(event.target.value),
                                },
                              })
                            }
                          />
                        </Field>
                      ))}
                    </FieldGroup>
                  )}
                </>
              )}
            </Card>
          </Section>
        </FieldSet>
      </Columns>
    </form>
  )
}
const levels = [
  [
    'limits',
    'Protected',
    'For someone you know from the internet. You choose how much memory and processor they get, and which addresses and ports.',
  ],
  [
    'trusted',
    'Trusted',
    'For a close friend. You only choose the servers. They use as much as they need, with any free address and port.',
  ],
  [
    'manage',
    'They also manage the server',
    'For someone who owns or pays for it. They get its containers, logs, metrics, storage, updates and terminal.',
  ],
] as const
function Means({
  title,
  state,
  children,
}: {
  title: string
  state: 'done' | 'stopped'
  children: string[]
}) {
  return (
    <div>
      <h3 className="font-semibold break-words">{title}</h3>
      <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0 text-[13px] text-muted-foreground">
        {children.map((text) => (
          <li key={text} className="flex items-baseline gap-2">
            <StateIcon state={state} />
            <span className="min-w-0 break-words">{text}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function NewSpacePage() {
  const { refresh, choose } = useWorkspace()
  const navigate = useNavigate()
  const [made, setMade] = useState<{
    id: string
    invitation?: { url: string; sent: boolean }
    problem?: string
  }>()
  return (
    <Page
      title={made ? 'The space is ready' : 'New space for a friend'}
      lead={
        made
          ? undefined
          : 'They host their own apps on your servers. They never see your apps.'
      }
      crumbs={[{ label: 'People', to: '/people' }]}
    >
      {made ? (
        <>
          <ErrorMessage message={made.problem ?? ''} />
          {made.invitation && <Invitation {...made.invitation} />}
          <Button
            variant="primary"
            className="self-start"
            onClick={() => {
              choose(made.id)
              void navigate({ to: '/people' })
            }}
          >
            Open the space
          </Button>
        </>
      ) : (
        <SpaceForm
          onSaved={(id, invitation, problem) => {
            refresh()
            setMade({ id, invitation, problem })
          }}
        />
      )}
    </Page>
  )
}
