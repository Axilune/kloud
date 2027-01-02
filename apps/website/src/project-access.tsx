import type { DnsGrant } from '@kloud/protocol/dns'
import type { Pm2Grant } from '@kloud/protocol/pm2'
import { ListChecks, Plus, ShieldCheck } from 'lucide-react'
import { useState, type FormEvent, type ReactNode } from 'react'
import {
  api,
  containerCapabilities,
  hasServer,
  type ContainerRow,
  type Grant,
  type ProjectAccess,
  type ProjectMember,
  type Service,
  type ServiceGrant,
  type ServiceList,
  type User,
} from './api'
import { ErrorMessage, useLive } from './components'
import { Choice, Choices } from './components/choice'
import { CopyButton } from './components/copy-button'
import { SearchField } from './components/search-field'
import { Alert, AlertDescription } from './components/ui/alert'
import { Card, TableCard } from './components/ui/card'
import {
  CheckboxTree,
  CheckboxTreeCheckboxState,
  getInitialCheckboxTreeValues,
  type CheckboxTreeItem,
} from './components/ui/checkbox-tree'
import { CollapsibleSection } from './components/ui/collapsible'
import { useConfirmation } from './components/ui/confirmation-dialog'
import { Button, Checkbox, Input, Label } from './components/ui/controls'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './components/ui/dialog'
import { Field, FieldGroup, FieldLabel, FieldSet } from './components/ui/field'
import { Form } from './components/ui/form'
import { SearchSelect } from './components/ui/search-select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './components/ui/table'
import { DnsMemberGrants } from './dns'
import { Section } from './page'
import { Pm2GrantsEditor } from './pm2-grants'
import { useAction } from './use-action'

const containerRights = {
  view: 'View',
  logs: 'Logs',
  lifecycle: 'Start, stop and restart',
  terminal: 'Interactive shell',
  configuration: 'Configuration',
}
const containerPermissionItems: CheckboxTreeItem[] = [
  { id: 1, parentId: 0, name: 'Everything', value: 'all' },
  ...containerCapabilities.map((value, index) => ({
    id: index + 2,
    parentId: 1,
    name: containerRights[value],
    value,
    dependentIds: value === 'view' ? [] : [2],
  })),
]

const rights = [
  { capability: 'read', label: 'See it', verb: 'See' },
  { capability: 'deploy', label: 'Deploy and set up', verb: 'Deploy' },
  { capability: 'update', label: 'Rename', verb: 'Rename' },
  { capability: 'reveal', label: 'Show secrets', verb: 'Show secrets of' },
  { capability: 'delete', label: 'Delete', verb: 'Delete' },
] as const

/** In words, such as "Deploy Web. See Worker. Add apps." */
function describeMember(member: ProjectMember, services: Service[]) {
  if (member.role === 'admin') return 'Everything in this project'
  const grants = member.service_grants ?? []
  const has = (capability: string, service: string | null) =>
    grants.some(
      (grant) => grant.capability === capability && grant.service === service,
    )
  const nameOf = (slug: string) =>
    services.find((service) => service.slug === slug)?.name ?? slug
  const sentences = [...rights].reverse().flatMap(({ capability, verb }) => {
    if (has(capability, null))
      // Seeing is part of every other right.
      return capability === 'read' &&
        grants.some(
          (grant) =>
            grant.service === null &&
            !['read', 'create'].includes(grant.capability),
        )
        ? []
        : [`${verb} every app`]
    const names = grants
      .filter(
        (grant) =>
          grant.capability === capability &&
          grant.service !== null &&
          (capability !== 'read' ||
            !grants.some(
              (other) =>
                other.service === grant.service && other.capability !== 'read',
            )),
      )
      .map((grant) => nameOf(grant.service!))
    return names.length ? [`${verb} ${names.join(', ')}`] : []
  })
  if (has('create', null)) sentences.push('Add apps')
  const others = [
    member.grants.length && 'containers',
    member.pm2_grants?.length && 'PM2',
    member.dns_grants?.length && 'DNS records',
  ].filter(Boolean)
  if (others.length) sentences.push(`Some rights on ${others.join(', ')}`)
  return sentences.length ? `${sentences.join('. ')}.` : 'Nothing yet'
}

export function ProjectAccessPage({
  user,
  project,
}: {
  user: User
  project: string
}) {
  const { confirm, confirmationDialog } = useConfirmation()
  const [revision, setRevision] = useState(0),
    [search, setSearch] = useState(''),
    [changing, setChanging] = useState<string>(),
    [inviting, setInviting] = useState(false),
    [message, setMessage] = useState(''),
    [link, setLink] = useState('')
  const action = useAction(() => setRevision((n) => n + 1))
  const base = `/projects/${project}/access`
  const { data, error: loadError } = useLive<ProjectAccess>(base, revision)
  const inventory = useLive<ContainerRow[]>(`/projects/${project}/containers`)
  const serviceList = useLive<ServiceList>(`/projects/${project}/services`)
  const services = serviceList.data?.services ?? []
  const query = search.trim().toLowerCase()
  const members =
    data?.members.filter((member) =>
      [member.name, member.username, member.email ?? ''].some((value) =>
        value.toLowerCase().includes(query),
      ),
    ) ?? []
  const member = data?.members.find((item) => item.id === changing)
  // Whoever manages all projects is not a member of each of them.
  const outside =
    hasServer(user, 'projects.manage') &&
    !data?.members.some((item) => item.id === user.id) &&
    !query
  const run = (name: string, work: () => Promise<unknown>) => {
    setMessage('')
    setLink('')
    return action.run(name, work)
  }
  const editor = {
    project,
    services,
    containers: inventory.data ?? [],
    mode: data?.grant_mode ?? ('id' as const),
  }
  async function change(id: string) {
    if (
      changing !== undefined &&
      changing !== id &&
      document.querySelector('[data-access-changed]') &&
      !(await confirm({
        title: 'Leave without saving?',
        description: `What you changed for ${member?.name ?? 'this person'} is not saved yet.`,
        actionLabel: 'Leave',
      }))
    )
      return
    setChanging(id)
    setMessage('')
  }
  async function remove(target: ProjectMember) {
    if (
      !(await confirm({
        title: `Remove ${target.name}?`,
        description:
          'They can no longer open this project. Their account stays.',
        actionLabel: 'Remove from project',
        variant: 'destructive',
      }))
    )
      return
    if (
      await run('remove', () => api(`${base}/members/${target.id}`, 'DELETE'))
    )
      setChanging(undefined)
  }
  return (
    <>
      {confirmationDialog}
      <ErrorMessage
        message={
          action.error || loadError || inventory.error || serviceList.error
        }
      />
      {link && (
        <Card role="status">
          <p>Send this link to the person you invited. It is shown only now.</p>
          <div className="flex flex-wrap items-center gap-2.5">
            <code className="min-w-0 flex-[1_1_260px] text-[13px] break-all">
              {link}
            </code>
            <CopyButton text={link} label="Copy the link" variant="secondary">
              Copy link
            </CopyButton>
          </div>
        </Card>
      )}
      {message && (
        <Alert role="status">
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      )}
      {data && (
        <Section
          title="People in this project"
          description="Everyone who manages Kloud can open it too."
          action={
            <Button variant="primary" onClick={() => setInviting(true)}>
              <Plus aria-hidden="true" />
              Give someone access
            </Button>
          }
        >
          {data.members.length > 7 && (
            <SearchField
              label="Find a person"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          )}
          <TableCard>
            <Table className="table-fixed">
              <TableHeader>
                <TableRow>
                  <TableHead className="desk:w-[30%]">Person</TableHead>
                  <TableHead className="max-desk:hidden">Can</TableHead>
                  <TableHead className="w-28">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {outside && (
                  <Person
                    name={user.name}
                    login={user.email ?? user.username}
                    can="Everything, manages Kloud"
                  >
                    <span className="text-[13px] text-muted-foreground">
                      You
                    </span>
                  </Person>
                )}
                {members.map((item) => (
                  <Person
                    key={item.id}
                    name={item.name}
                    login={item.email ?? item.username}
                    can={`${item.disabled ? 'Account disabled. ' : ''}${describeMember(item, services)}`}
                    you={item.id === user.id}
                    chosen={item.id === changing}
                  >
                    <Button
                      size="sm"
                      aria-label={`Change ${item.name}`}
                      aria-pressed={item.id === changing}
                      onClick={() => void change(item.id)}
                    >
                      Change
                    </Button>
                  </Person>
                ))}
                {!members.length && !outside && (
                  <TableRow>
                    <TableCell
                      colSpan={3}
                      className="h-24 text-center text-muted-foreground"
                    >
                      {query ? 'Nobody matches that.' : 'Nobody yet.'}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </TableCard>
        </Section>
      )}
      {member && (
        <MemberForm
          key={member.id}
          {...editor}
          member={member}
          busy={!!action.busy}
          onCancel={() => setChanging(undefined)}
          onRemove={() => void remove(member)}
          onSave={async (body) => {
            if (
              await run('save', () =>
                api(`${base}/members/${member.id}`, 'PUT', body),
              )
            ) {
              setMessage(`Saved what ${member.name} can do.`)
              setChanging(undefined)
            }
          }}
        />
      )}
      {data && (
        <Section
          title="Rights on containers"
          description="New rights on a container follow either this one container, or whichever container has its name. With the name they stay when the container is created again."
          action={
            <SearchSelect
              aria-label="New rights on containers follow"
              className="w-56"
              value={data.grant_mode}
              disabled={!!action.busy}
              onChange={(event) => {
                const grant_mode = event.target.value
                void run('mode', () =>
                  api(`${base}/settings`, 'PUT', { grant_mode }),
                )
              }}
            >
              <option value="id">This one container</option>
              <option value="name">The name of it</option>
            </SearchSelect>
          }
        >
          {null}
        </Section>
      )}
      <Dialog
        open={inviting}
        onOpenChange={(open) => !action.busy && setInviting(open)}
      >
        <DialogContent className="max-w-3xl">
          <DialogHeader className="pr-6">
            <DialogTitle>Give someone access</DialogTitle>
            <DialogDescription>
              They get an invitation to this project. Somebody who already has
              an account keeps it.
            </DialogDescription>
          </DialogHeader>
          <ErrorMessage message={action.error} />
          <MemberForm
            {...editor}
            busy={!!action.busy}
            onCancel={() => setInviting(false)}
            onSave={async (body) => {
              let made: { enrollmentUrl?: string } = {}
              if (
                await run('invite', async () => {
                  made = await api(`${base}/members`, 'POST', body)
                })
              ) {
                setInviting(false)
                if (made.enrollmentUrl) setLink(made.enrollmentUrl)
                else setMessage('They can use this project now.')
              }
            }}
          />
        </DialogContent>
      </Dialog>
    </>
  )
}

function Person({
  name,
  login,
  can,
  you,
  chosen,
  children,
}: {
  name: string
  login: string
  can: string
  you?: boolean
  chosen?: boolean
  children: ReactNode
}) {
  return (
    <TableRow data-state={chosen ? 'selected' : undefined}>
      <TableCell className="whitespace-normal">
        <div className="font-semibold break-words">
          {name}
          {you && <span className="font-normal text-dim"> (you)</span>}
        </div>
        <div className="text-[12.5px] break-all text-muted-foreground">
          {login}
        </div>
        <div className="mt-1 text-[12.5px] break-words text-muted-foreground desk:hidden">
          {can}
        </div>
      </TableCell>
      <TableCell className="break-words whitespace-normal max-desk:hidden">
        {can}
      </TableCell>
      <TableCell className="text-right">{children}</TableCell>
    </TableRow>
  )
}

/** What one person can do. Without a member it invites somebody new. */
function MemberForm({
  project,
  services,
  containers,
  mode,
  member,
  busy,
  onSave,
  onCancel,
  onRemove,
}: {
  project: string
  services: Service[]
  containers: ContainerRow[]
  mode: 'id' | 'name'
  member?: ProjectMember
  busy: boolean
  onSave: (body: unknown) => Promise<void>
  onCancel: () => void
  onRemove?: () => void
}) {
  const [role, setRole] = useState(member?.role ?? 'member'),
    [grants, setGrants] = useState<Grant[]>(member?.grants ?? []),
    [serviceGrants, setServiceGrants] = useState<ServiceGrant[]>(
      member?.service_grants ?? [],
    ),
    [pm2Grants, setPm2Grants] = useState<Pm2Grant[]>(member?.pm2_grants ?? []),
    [dnsGrants, setDnsGrants] = useState<DnsGrant[]>(member?.dns_grants ?? [])
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b)
  // The same rights can be picked in another order.
  const sorted = (list: ServiceGrant[]) =>
    list.map((grant) => `${grant.capability} ${grant.service}`).sort()
  const dnsChanged = !same(dnsGrants, member?.dns_grants ?? [])
  const changed =
    !member ||
    role !== member.role ||
    dnsChanged ||
    !same(grants, member.grants) ||
    !same(pm2Grants, member.pm2_grants ?? []) ||
    !same(sorted(serviceGrants), sorted(member.service_grants ?? []))
  const all = role === 'admin'
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void onSave({
      role,
      grants,
      service_grants: serviceGrants,
      pm2_grants: pm2Grants,
      ...(dnsChanged || !member ? { dns_grants: dnsGrants } : {}),
      ...(member
        ? {}
        : { email: new FormData(event.currentTarget).get('email') }),
    })
  }
  const save = (
    <Button type="submit" variant="primary" disabled={busy || !changed}>
      {busy ? 'Saving…' : member ? 'Save' : 'Give access'}
    </Button>
  )
  const body = (
    <FieldSet disabled={busy} className="min-w-0 gap-4">
      {!member && (
        <Field className="max-w-sm">
          <FieldLabel>Email address</FieldLabel>
          <Input
            name="email"
            type="email"
            required
            maxLength={254}
            autoComplete="email"
            placeholder="person@example.com"
          />
        </Field>
      )}
      <Choices label="How much they can do">
        <Choice
          icon={ListChecks}
          title="Only what you pick"
          detail="Per app, and nothing else"
          chosen={!all}
          disabled={busy}
          onChoose={() => setRole('member')}
        />
        <Choice
          icon={ShieldCheck}
          title="Everything in this project"
          detail="Also later apps, and who can use it"
          chosen={all}
          disabled={busy}
          onChoose={() => setRole('admin')}
        />
      </Choices>
      {!all && (
        <>
          <ServiceRights
            services={services}
            value={serviceGrants}
            onChange={setServiceGrants}
          />
          <CollapsibleSection
            title="Logs, containers, PM2 and DNS"
            count={grants.length + pm2Grants.length + dnsGrants.length}
          >
            <div className="flex flex-col gap-6">
              <ContainerRights
                containers={containers}
                mode={mode}
                grants={grants}
                onChange={setGrants}
              />
              <Pm2GrantsEditor
                project={project}
                value={pm2Grants}
                onChange={setPm2Grants}
                disabled={false}
              />
              <DnsMemberGrants
                project={project}
                grants={dnsGrants}
                onChange={setDnsGrants}
                disabled={false}
              />
            </div>
          </CollapsibleSection>
        </>
      )}
    </FieldSet>
  )
  return (
    <Form
      aria-busy={busy}
      onSubmit={submit}
      className="min-w-0"
      data-access-changed={member && changed ? '' : undefined}
    >
      {member ? (
        <Section
          title={`What ${member.name} can do`}
          description="Pick per app. A right that needs another one turns it on as well."
          action={
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={onRemove}
              >
                Remove from project
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={onCancel}
              >
                Cancel
              </Button>
              {save}
            </div>
          }
        >
          {body}
        </Section>
      ) : (
        <>
          {body}
          <DialogFooter className="border-t border-border pt-4">
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={onCancel}
            >
              Cancel
            </Button>
            {save}
          </DialogFooter>
        </>
      )}
    </Form>
  )
}

/** A row for each app and a column for each right. */
function ServiceRights({
  services,
  value,
  onChange,
}: {
  services: Service[]
  value: ServiceGrant[]
  onChange: (value: ServiceGrant[]) => void
}) {
  const has = (
    capability: ServiceGrant['capability'],
    service: string | null,
  ) =>
    value.some(
      (grant) => grant.capability === capability && grant.service === service,
    )
  function toggle(
    capability: ServiceGrant['capability'],
    service: string | null,
    on: boolean,
  ) {
    const others = value.filter(
      (grant) =>
        grant.service !== service ||
        (grant.capability !== capability &&
          // Every other right needs to see the app.
          (on || capability !== 'read' || grant.capability === 'create')),
    )
    if (!on) return onChange(others)
    onChange([
      ...others,
      { capability, service },
      ...(['read', 'create'].includes(capability) || has('read', service)
        ? []
        : [{ capability: 'read' as const, service }]),
    ])
  }
  const rows = [
    { slug: null, name: 'Every app, also later ones' },
    ...services.map(({ slug, name }) => ({ slug, name })),
  ]
  return (
    <>
      <TableCard>
        {/* On a phone the rights are listed below each app, so none is out of sight. */}
        <Table className="desk:min-w-[620px] max-desk:block">
          <TableHeader className="max-desk:hidden">
            <TableRow>
              <TableHead className="w-[30%]">App</TableHead>
              {rights.map((right) => (
                <TableHead key={right.capability} className="px-3! text-center">
                  {right.label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody className="max-desk:block">
            {rows.map((row) => (
              <TableRow
                key={row.slug ?? ''}
                className="max-desk:grid max-desk:grid-cols-2 max-desk:py-2"
              >
                <TableCell className="break-words whitespace-normal max-desk:col-span-2 max-desk:pb-1 max-desk:font-semibold">
                  {row.name}
                </TableCell>
                {rights.map(({ capability, label }) => {
                  const everywhere = row.slug !== null && has(capability, null)
                  return (
                    <TableCell
                      key={capability}
                      className="px-3! text-center max-desk:px-4! max-desk:py-1 max-desk:text-left"
                    >
                      <Label className="inline-flex items-center gap-2.5 align-middle leading-snug font-normal whitespace-normal max-desk:min-h-9">
                        <Checkbox
                          aria-label={`${label}: ${row.name}`}
                          className="align-middle"
                          checked={everywhere || has(capability, row.slug)}
                          disabled={everywhere}
                          onCheckedChange={(on) =>
                            toggle(capability, row.slug, on === true)
                          }
                        />
                        <span className="desk:hidden">{label}</span>
                      </Label>
                    </TableCell>
                  )
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableCard>
      <Field orientation="horizontal" className="items-center gap-2.5">
        <Checkbox
          checked={has('create', null)}
          onCheckedChange={(on) => toggle('create', null, on === true)}
        />
        <FieldLabel>Add apps to this project</FieldLabel>
      </Field>
    </>
  )
}

function ContainerRights({
  containers,
  mode,
  grants,
  onChange,
}: {
  containers: ContainerRow[]
  mode: 'id' | 'name'
  grants: Grant[]
  onChange: (grants: Grant[]) => void
}) {
  const [kind, setKind] = useState<Grant['kind']>(mode),
    [selected, setSelected] = useState(''),
    [capabilities, setCapabilities] = useState<Grant['capability'][]>(['view'])
  function addGrant() {
    const row = containers.find(
      (c) => `${c.connector_id}:${c.container_id}` === selected,
    )
    if (kind !== 'all' && !row) return
    const next = [
      ...new Set([
        ...capabilities,
        ...(capabilities.length ? ['view' as const] : []),
      ]),
    ].map((capability) => ({
      capability,
      kind,
      connector_id: kind === 'all' ? null : row!.connector_id,
      target:
        kind === 'all'
          ? null
          : kind === 'id'
            ? row!.container_id
            : row!.data.name,
    }))
    onChange([
      ...grants,
      ...next.filter(
        (g) => !grants.some((o) => JSON.stringify(o) === JSON.stringify(g)),
      ),
    ])
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <h3 className="font-medium">Containers</h3>
        <p className="text-[13px] text-muted-foreground">
          For logs, a terminal and restarts. Every other right includes View.
        </p>
        {grants.map((g, index) => (
          <div
            key={index}
            className="flex flex-wrap items-center gap-2 text-sm"
          >
            <span className="break-all">
              {containerRights[g.capability]}:{' '}
              {g.kind === 'all'
                ? 'All containers in this project'
                : `${g.target} on ${containers.find((c) => c.connector_id === g.connector_id)?.connector_name ?? g.connector_id}`}
            </span>
            <Button
              type="button"
              aria-label={`Remove ${g.capability} grant ${index + 1}`}
              onClick={() =>
                onChange(
                  grants.filter(
                    (_, i) =>
                      i !== index &&
                      !(
                        g.capability === 'view' &&
                        grants[i]?.kind === g.kind &&
                        grants[i]?.connector_id === g.connector_id &&
                        grants[i]?.target === g.target
                      ),
                  ),
                )
              }
            >
              Remove
            </Button>
          </div>
        ))}
        {!grants.length && (
          <p className="text-muted-foreground text-sm">
            No rights on containers yet.
          </p>
        )}
      </div>
      <FieldGroup className="flex flex-wrap gap-4 items-end flex-row">
        <Field>
          <FieldLabel>For</FieldLabel>
          <SearchSelect
            aria-label="Which containers"
            value={kind}
            onChange={(e) => setKind(e.target.value as Grant['kind'])}
          >
            <option value="all">All containers of this project</option>
            <option value="id">This one container</option>
            <option value="name">Whichever has its name</option>
          </SearchSelect>
        </Field>
        {kind !== 'all' && (
          <Field>
            <FieldLabel>Container</FieldLabel>
            <SearchSelect
              aria-label="Container"
              value={selected}
              onChange={(e) => setSelected(e.target.value)}
            >
              <option value="">Select container</option>
              {containers.map((c) => (
                <option
                  key={`${c.connector_id}:${c.container_id}`}
                  value={`${c.connector_id}:${c.container_id}`}
                >
                  {c.data.name} ({c.connector_name})
                </option>
              ))}
            </SearchSelect>
          </Field>
        )}
        <Button
          type="button"
          onClick={addGrant}
          disabled={!capabilities.length || (kind !== 'all' && !selected)}
        >
          Add these rights
        </Button>
      </FieldGroup>
      <CheckboxTree
        data={containerPermissionItems}
        value={getInitialCheckboxTreeValues(
          containerPermissionItems,
          capabilities,
        )}
        onChange={(states) =>
          setCapabilities(
            containerCapabilities.filter((capability) =>
              states.some(
                (state) =>
                  state.value === capability &&
                  state.state === CheckboxTreeCheckboxState.CHECKED,
              ),
            ),
          )
        }
      />
    </div>
  )
}
