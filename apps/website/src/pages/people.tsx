import { ToggleGroup, ToggleGroupItem } from '../components/ui/toggle-group'
import { Link, useNavigate } from '@tanstack/react-router'
import { Plus, TriangleAlert } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import type { SpaceLimits } from '@kloud/protocol/spaces'
import { api, hasServer, type Connector, type Project } from '../api'
import { ErrorMessage, useLive } from '../components'
import { CopyButton } from '../components/copy-button'
import { Users } from '../components/users'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert'
import { Card } from '../components/ui/card'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { Button, Checkbox, Input } from '../components/ui/controls'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '../components/ui/field'
import { Form } from '../components/ui/form'
import { Switch } from '../components/ui/switch'
import { activeTab, Nothing, Page, Row, RowList, Section } from '../page'
import { useAction } from '../use-action'
import { ownSpace, useWorkspace } from '../workspace'
import { memory, SpaceUsage, type SpaceRow } from './space-usage'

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

/** Accounts, also shown under Manage Kloud. */
export function Accounts() {
  const { user } = useWorkspace()
  const [turn, setTurn] = useState(0),
    [invitation, setInvitation] = useState('')
  const action = useAction(() => setTurn((n) => n + 1))
  const { data: projects } = useLive<Project[]>('/projects')
  return (
    <>
      <ErrorMessage message={action.error} />
      {invitation && <Invitation url={invitation} />}
      <Users
        revision={turn}
        current={user}
        projects={projects ?? []}
        action={(path, method, body) =>
          action.run('save', async () => {
            const made = await api<{ enrollmentUrl?: string }>(
              path,
              method,
              body,
            )
            setInvitation(made.enrollmentUrl ?? '')
          })
        }
      />
    </>
  )
}
export function SpaceCards() {
  const { choose } = useWorkspace()
  const navigate = useNavigate()
  const { data, error } = useLive<SpaceList>('/spaces')
  return (
    <>
      <ErrorMessage message={error} />
      {data && !data.spaces.length && (
        <Nothing title="No spaces yet">
          <p className="max-w-[60ch] text-[13px] text-muted-foreground">
            A friend with a space hosts their own apps on your servers, with or
            without limits. They never see your apps.
          </p>
          <Button asChild>
            <Link to="/people/new-space">Create a space for a friend</Link>
          </Button>
        </Nothing>
      )}
      {data?.spaces.map((space) => (
        <Section
          key={space.id}
          title={space.name}
          description={
            space.members.map((item) => item.name).join(', ') ||
            'Nobody is in this space yet.'
          }
          action={
            <Button
              onClick={() => {
                choose(space.id)
                void navigate({ to: '/people' })
              }}
            >
              Manage
            </Button>
          }
        >
          <SpaceUsage space={space} />
        </Section>
      ))}
    </>
  )
}

function OwnPeople({ tab: wanted }: { tab?: string }) {
  const { user, projects } = useWorkspace()
  const spaces = hasServer(user, 'projects.manage')
  const accounts = hasServer(user, 'users.manage')
  const managed = projects.filter((item) => item.can_manage && !item.standalone)
  const tabs = [
    ...(spaces ? [{ id: 'spaces', label: 'Spaces' }] : []),
    ...(accounts ? [{ id: 'accounts', label: 'Accounts' }] : []),
    { id: 'projects', label: 'Project access' },
  ]
  const tab = activeTab(tabs, wanted)
  return (
    <Page
      title="People"
      tabs={tabs}
      tab={tab}
      actions={
        spaces && (
          <Button asChild variant="primary">
            <Link to="/people/new-space">
              <Plus aria-hidden="true" />
              New space
            </Link>
          </Button>
        )
      }
    >
      {tab === 'spaces' && <SpaceCards />}
      {tab === 'accounts' && <Accounts />}
      {tab === 'projects' &&
        (managed.length ? (
          <>
            <p className="max-w-[72ch] text-[13px] text-muted-foreground">
              To work together on one project, give someone access to only that
              project.
            </p>
            <RowList>
              {managed.map((item) => (
                <Row key={item.slug} title={item.name}>
                  <Button asChild>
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
          </>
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
    <Page title={`People in ${spaceName}`} error={error}>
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
                        ? 'This account is disabled'
                        : 'Manages everything in this space',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                >
                  {data!.can_manage && member.pending && (
                    <Button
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
            <Form onSubmit={add} layout="inline">
              <Field className="w-sm max-w-full">
                <FieldLabel>Add someone</FieldLabel>
                <Input
                  name="person"
                  required
                  autoComplete="off"
                  placeholder="Email address"
                />
              </Field>
              <Button disabled={!!action.busy}>Add</Button>
            </Form>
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
  return (
    <Form onSubmit={submit} className="max-w-3xl">
      <FieldSet disabled={!!busy} className="flex flex-col gap-6">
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
              <FieldLabel>Who is it for? (optional)</FieldLabel>
              <Input
                autoComplete="off"
                placeholder="Email address"
                value={person}
                onChange={(event) => setPerson(event.target.value)}
              />
            </Field>
          )}
        </FieldGroup>
        <Field>
          <FieldLabel>How much do you trust them?</FieldLabel>
          <ToggleGroup
            type="single"
            spacing={2}
            aria-label="How much do you trust them?"
            className="grid w-full gap-3 sm:grid-cols-2"
            value={limits.trusted ? 'trusted' : 'limits'}
            onValueChange={(value) =>
              value &&
              set({
                trusted: value === 'trusted',
                all_servers: false,
                admin: false,
              })
            }
          >
            {(
              [
                [
                  'limits',
                  'Set limits',
                  'You choose the servers, memory, addresses and ports.',
                ],
                [
                  'trusted',
                  'Trusted friend',
                  'You only choose the servers. No limits on what they use.',
                ],
              ] as const
            ).map(([value, title, detail]) => (
              <ToggleGroupItem
                key={value}
                value={value}
                variant="outline"
                className="h-auto flex-col items-start gap-1 rounded-lg px-4 py-3 text-left whitespace-normal data-[state=on]:border-primary"
              >
                <span className="font-semibold">{title}</span>
                <span className="text-[13px] font-normal text-muted-foreground">
                  {detail}
                </span>
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </Field>
        <FieldSet className="flex flex-col gap-3">
          <FieldLegend>Servers they can use</FieldLegend>
          {limits.trusted && (
            <Field orientation="horizontal">
              <Switch
                checked={limits.all_servers}
                onCheckedChange={(all_servers) =>
                  set({ all_servers, admin: false })
                }
              />
              <FieldLabel>All of them, also ones you connect later</FieldLabel>
            </Field>
          )}
          {!limits.all_servers && (
            <>
              {servers?.map((server) => (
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
                  <FieldLabel>{server.name}</FieldLabel>
                </Field>
              ))}
              {servers && !servers.length && (
                <p className="text-[13px] text-muted-foreground">
                  Connect a server first.
                </p>
              )}
            </>
          )}
        </FieldSet>
        {limits.trusted && !limits.all_servers && user.admin && (
          <Field orientation="horizontal" className="items-start">
            <Switch
              checked={limits.admin}
              onCheckedChange={(admin) => set({ admin })}
            />
            <FieldContent>
              <FieldLabel>They also manage these servers</FieldLabel>
              <FieldDescription>
                For someone who owns or pays for the server. They get its
                containers, logs, metrics, storage, updates and terminal.
              </FieldDescription>
            </FieldContent>
          </Field>
        )}
        {limits.admin && (
          <Alert>
            <TriangleAlert aria-hidden="true" />
            <AlertTitle>They can read everything on these servers</AlertTitle>
            <AlertDescription>
              <p>
                That includes the variables, files and databases of your own
                apps there, and visitors&apos; traffic that passes through on
                its way to another server. Services that you share on the
                private network can be reached from there too.
              </p>
              {chosen?.some((item) => item.runs_kloud) && (
                <p className="font-semibold text-foreground">
                  Kloud itself runs on{' '}
                  {chosen
                    .filter((item) => item.runs_kloud)
                    .map((item) => item.name)
                    .join(' and ')}
                  . Whoever manages that server can take over all of Kloud and
                  every server in it.
                </p>
              )}
            </AlertDescription>
          </Alert>
        )}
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
                <FieldLabel>Processor cores for all their apps</FieldLabel>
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
              <FieldLabel>
                Addresses they can use under your domains (optional)
              </FieldLabel>
              <Input
                placeholder="sam.example.com"
                autoComplete="off"
                value={domains}
                onChange={(event) => setDomains(event.target.value)}
              />
              <FieldDescription>
                With sam.example.com they can use blog.sam.example.com, and
                nothing else under example.com.
              </FieldDescription>
            </Field>
            <Field orientation="horizontal">
              <Switch
                checked={limits.own_domains}
                onCheckedChange={(own_domains) => set({ own_domains })}
              />
              <FieldLabel>They can use domains of their own</FieldLabel>
            </Field>
            <Field orientation="horizontal">
              <Switch
                checked={!!limits.ports}
                onCheckedChange={(on) =>
                  set({ ports: on ? { from: 30000, to: 30020 } : null })
                }
              />
              <FieldLabel>
                They can open ports, for example for games
              </FieldLabel>
            </Field>
            {limits.ports && (
              <FieldGroup className="grid max-w-md gap-4 sm:grid-cols-2">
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
        <div className="grid gap-4 sm:grid-cols-2">
          <Card>
            <h2>They can</h2>
            <ul className="m-0 flex list-disc flex-col gap-1.5 pl-4 text-[13px] text-muted-foreground">
              <li>Host apps, sites and databases of their own</li>
              {limits.trusted ? (
                <>
                  <li>
                    {limits.all_servers
                      ? 'Use all your servers, also ones you add later'
                      : `${limits.admin ? 'Use and manage' : 'Use'} ${names || 'the servers you choose'}`}
                  </li>
                  <li>Use as much memory and processor as they need</li>
                  <li>Use any address that is still free, and open ports</li>
                </>
              ) : (
                <li>
                  Use up to {memory(limits.memory_mb)} of memory and{' '}
                  {limits.cpus} processor cores
                </li>
              )}
              {!limits.trusted && !!suffixes.length && (
                <li>Use addresses under {suffixes.join(' and ')}</li>
              )}
              {!limits.trusted && limits.ports && (
                <li>
                  Open ports {limits.ports.from} to {limits.ports.to}
                </li>
              )}
            </ul>
          </Card>
          <Card>
            <h2>They cannot</h2>
            <ul className="m-0 flex list-disc flex-col gap-1.5 pl-4 text-[13px] text-muted-foreground">
              {limits.admin ? (
                <>
                  <li>See your other servers, or what runs on them</li>
                  <li>
                    See your people, saved connections or the backups of Kloud
                  </li>
                  <li>
                    Connect or remove servers, or give anyone access to them
                  </li>
                </>
              ) : (
                <>
                  <li>See your apps, logs, variables or servers</li>
                  <li>Reach your containers or the files of the server</li>
                  <li>Connect servers or invite others</li>
                </>
              )}
            </ul>
          </Card>
        </div>
        <p className="text-[13px] text-muted-foreground">
          Disk space has no limit in either case. You can switch between the two
          at any time; it applies from the next deployment on.
        </p>
      </FieldSet>
      <ErrorMessage message={error} />
      <Button variant="primary" className="self-start" disabled={!!busy}>
        {busy ? 'Saving…' : space ? 'Save' : 'Create space'}
      </Button>
    </Form>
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
