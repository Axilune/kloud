import { MailPlus } from 'lucide-react'
import { useRef, useState, type FormEvent } from 'react'
import { FieldSet, Field, FieldLabel } from '@/components/ui/field'
import { Form } from '@/components/ui/form'
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  hasServer,
  type Project,
  type ServerCapability,
  type User,
} from '../api'
import { ErrorMessage } from '../components'
import { SearchField } from './search-field'
import { ServerPermissionTree } from './server-permission-tree'
import { StateMark } from './state-mark'
import { TableCard } from './ui/card'
import { useConfirmation } from './ui/confirmation-dialog'
import { Button, Checkbox, Input } from './ui/controls'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogDescription,
  DialogTitle,
} from './ui/dialog'
import { ToggleGroup, ToggleGroupItem } from './ui/toggle-group'

export type Account = User & {
  disabled: boolean
  enrolled: boolean
  invited: boolean
  projects: string[]
}
type Action = (path: string, method: string, body: unknown) => Promise<boolean>
export interface AccountTools {
  current: User
  projects: Project[]
  action: Action
  /** Why the last action did not work. */
  error: string
}
type EditorProps = AccountTools & { user?: Account }
/** Names the spaces of friends that an account is in, and nothing else. */
export type Belongs = (user: Account) => string[]

const isProtected = (user: Account, current: User) =>
  !current.admin && (user.admin || !!user.capabilities?.length)

/** What the rights of an account let it do, in a few words. */
const rights: Record<ServerCapability, string> = {
  'dns.manage': 'domains',
  'users.manage': 'accounts',
  'projects.create': 'new projects',
  'projects.manage': 'all projects',
  'connectors.manage': 'servers',
  'connectors.operate': 'containers on servers',
  'inventory.manage': 'assigning containers',
  'volumes.delete': 'deleting volumes',
  'git.create': 'connecting Git',
  'git.manage': 'all Git connections',
}
function mayDo(user: Account, friend: boolean) {
  if (user.admin) return 'Everything'
  const list = (user.capabilities ?? []).map((item) => rights[item])
  if (!list.length)
    return friend ? 'Nothing, only in the space' : 'Nothing, only in projects'
  const text =
    list.length > 3
      ? `${list.slice(0, 2).join(', ')} and ${list.length - 2} more`
      : list.join(', ')
  return text[0]!.toUpperCase() + text.slice(1)
}
function canOpen(user: Account, projects: Project[]) {
  if (user.admin) return 'Everything, manages Kloud'
  if (hasServer(user, 'projects.manage')) return 'Every project'
  const names = user.projects.map(
    (slug) => projects.find((item) => item.slug === slug)?.name ?? slug,
  )
  if (!names.length) return 'No projects yet'
  return names.length > 3
    ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`
    : names.join(', ')
}
function AccountState({ user }: { user: Account }) {
  return user.disabled ? (
    <StateMark state="stopped" label="Off" />
  ) : user.invited ? (
    <StateMark state="new" label="Invited" />
  ) : (
    <StateMark state="done" label="On" className="text-foreground" />
  )
}
function Who({ user, children }: { user: Account; children?: string }) {
  return (
    <>
      <div className="font-semibold break-words">{user.name}</div>
      {user.email && (
        <div className="text-[13px] break-all text-muted-foreground">
          {user.email}
        </div>
      )}
      {children && (
        <div className="mt-0.5 text-[13px] text-muted-foreground desk:hidden">
          {children}
        </div>
      )}
    </>
  )
}

/** What you can do with one account: change it, or invite them again. */
function AccountActions({
  user,
  tools,
  self = false,
}: {
  user: Account
  tools: AccountTools
  /** Also offers it for your own account. */
  self?: boolean
}) {
  const { confirm, confirmationDialog } = useConfirmation()
  const { current, action } = tools
  if (user.id === current.id && !self)
    return <span className="text-[13px] text-dim">You</span>
  if (isProtected(user, current))
    return (
      <span className="text-[13px] text-dim">
        Only an administrator can change this
      </span>
    )
  return (
    <div className="flex flex-wrap justify-end gap-2">
      {confirmationDialog}
      {user.invited && !user.disabled && user.id !== current.id && (
        <Button
          size="sm"
          aria-label={`New invite link for ${user.name}`}
          onClick={async () => {
            if (
              await confirm({
                title: `Make a new invite link for ${user.name}?`,
                description: 'The link that they have now stops working.',
                actionLabel: 'New invite link',
              })
            )
              void action(`/admin/users/${user.id}/enrollment`, 'POST', {})
          }}
        >
          New invite link
        </Button>
      )}
      <UserDialog user={user} {...tools} />
    </div>
  )
}

const edge = 'whitespace-normal align-top first:pl-[18px] last:pr-[18px]'

/** The people who work on your own projects. */
export function Team({
  accounts,
  tools,
}: {
  accounts: Account[]
  tools: AccountTools
}) {
  return (
    <TableCard>
      <Table>
        <TableCaption className="sr-only">
          People of your team and what they can open
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Person</TableHead>
            <TableHead className="max-desk:hidden">Can open</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {accounts.map((user) => (
            <TableRow key={user.id}>
              <TableCell className={edge}>
                <Who user={user}>{canOpen(user, tools.projects)}</Who>
                {(user.invited || user.disabled) && (
                  <p className="mt-0.5 text-[13px] text-status-warning">
                    {user.disabled
                      ? 'Turned off, cannot sign in'
                      : 'Invited, has not accepted yet'}
                  </p>
                )}
              </TableCell>
              <TableCell
                className={`${edge} text-muted-foreground max-desk:hidden`}
              >
                {canOpen(user, tools.projects)}
              </TableCell>
              <TableCell className={`${edge} text-right`}>
                <AccountActions user={user} tools={tools} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableCard>
  )
}

const filters = [
  ['all', 'All'],
  ['team', 'Team'],
  ['friends', 'Friends'],
  ['off', 'Turned off'],
] as const
type Filter = (typeof filters)[number][0]

/** Every account, with what it may do outside of single projects. */
export function Accounts({
  accounts,
  error,
  belongs,
  tools,
}: {
  accounts?: Account[]
  error: string
  /** Left out for someone who cannot see the spaces. */
  belongs?: Belongs
  tools: AccountTools
}) {
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const query = search.trim().toLowerCase()
  const shown =
    accounts?.filter((user) => {
      const spaces = belongs?.(user) ?? []
      if (filter === 'off' && !user.disabled) return false
      if (filter === 'team' && spaces.length) return false
      if (filter === 'friends' && !spaces.length) return false
      return [user.name, user.username, user.email ?? '', ...spaces].some(
        (value) => value.toLowerCase().includes(query),
      )
    }) ?? []
  return (
    <>
      <div className="flex flex-wrap items-center gap-2.5">
        <SearchField
          label="Find a name or email address"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <ToggleGroup
          type="single"
          aria-label="Which accounts"
          value={filter}
          onValueChange={(value) => value && setFilter(value as Filter)}
        >
          {filters
            .filter(([id]) => belongs || id === 'all' || id === 'off')
            .map(([id, label]) => (
              <ToggleGroupItem key={id} value={id}>
                {label}
              </ToggleGroupItem>
            ))}
        </ToggleGroup>
      </div>
      <ErrorMessage message={error} />
      <TableCard>
        <Table>
          <TableCaption className="sr-only">
            Accounts, what they may do and whether they can sign in
          </TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>Account</TableHead>
              {belongs && (
                <TableHead className="max-desk:hidden">Belongs to</TableHead>
              )}
              <TableHead className="max-desk:hidden">
                May do for all of Kloud
              </TableHead>
              <TableHead>State</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((user) => {
              const spaces = belongs?.(user) ?? []
              const text = mayDo(user, !!spaces.length)
              return (
                <TableRow key={user.id}>
                  <TableCell className={edge}>
                    <Who user={user}>{text}</Who>
                  </TableCell>
                  {belongs && (
                    <TableCell
                      className={`${edge} text-muted-foreground max-desk:hidden`}
                    >
                      {spaces.join(', ') || 'Team'}
                    </TableCell>
                  )}
                  <TableCell
                    className={`${edge} text-muted-foreground max-desk:hidden`}
                  >
                    {text}
                  </TableCell>
                  <TableCell className={edge}>
                    <AccountState user={user} />
                  </TableCell>
                  <TableCell className={`${edge} text-right`}>
                    <AccountActions user={user} tools={tools} self />
                  </TableCell>
                </TableRow>
              )
            })}
            {!shown.length && (
              <TableRow>
                <TableCell
                  colSpan={5}
                  className="h-28 text-center whitespace-normal text-muted-foreground"
                >
                  {accounts
                    ? 'No account matches that.'
                    : error
                      ? 'The accounts could not be loaded.'
                      : 'Loading…'}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </TableCard>
    </>
  )
}

export const InviteButton = (tools: AccountTools) => <UserDialog {...tools} />

function UserDialog(props: EditorProps) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!submitting.current) setOpen(next)
      }}
    >
      <Button
        ref={trigger}
        type="button"
        variant={props.user ? 'secondary' : 'primary'}
        size={props.user ? 'sm' : 'default'}
        aria-label={props.user ? `Change ${props.user.name}` : undefined}
        onClick={() => setOpen(true)}
      >
        {props.user ? (
          'Change'
        ) : (
          <>
            <MailPlus aria-hidden="true" />
            Invite someone
          </>
        )}
      </Button>
      <DialogContent
        className="max-w-xl"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          trigger.current?.focus()
        }}
      >
        <DialogHeader className="pr-6">
          <DialogTitle className="break-all">
            {props.user ? `Change ${props.user.name}` : 'Invite someone'}
          </DialogTitle>
          <DialogDescription>
            {props.user
              ? 'What they may do here, which projects they can open and whether they can sign in.'
              : 'They get a link to choose a password. Someone who already has an account keeps it, with the same password.'}
          </DialogDescription>
        </DialogHeader>
        <UserForm
          {...props}
          busy={busy}
          onCancel={() => setOpen(false)}
          action={async (...args) => {
            if (submitting.current) return false
            submitting.current = true
            setBusy(true)
            try {
              const success = await props.action(...args)
              if (success) setOpen(false)
              return success
            } finally {
              submitting.current = false
              setBusy(false)
            }
          }}
        />
      </DialogContent>
    </Dialog>
  )
}

function UserForm({
  user,
  current,
  projects,
  action,
  error,
  busy,
  onCancel,
}: EditorProps & { busy: boolean; onCancel: () => void }) {
  const [selected, setSelected] = useState(user?.projects ?? [])
  const [disabled, setDisabled] = useState(user?.disabled ?? false)
  const [admin, setAdmin] = useState(user?.admin ?? false)
  const [capabilities, setCapabilities] = useState<ServerCapability[]>(
    user?.capabilities ?? [],
  )
  const [failed, setFailed] = useState(false)
  const allProjects = admin || capabilities.includes('projects.manage')
  const changed =
    !user ||
    disabled !== user.disabled ||
    admin !== user.admin ||
    JSON.stringify([...selected].sort()) !==
      JSON.stringify([...user.projects].sort()) ||
    JSON.stringify([...capabilities].sort()) !==
      JSON.stringify([...(user.capabilities ?? [])].sort())
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFailed(false)
    const body = user
      ? {
          // Until they accept, there is no account here to disable.
          ...(user.invited ? {} : { disabled }),
          ...(hasServer(current, 'projects.manage')
            ? { projects: selected }
            : {}),
          ...(current.admin ? { admin, capabilities } : {}),
        }
      : {
          email: new FormData(event.currentTarget).get('email'),
          ...(current.admin ? { admin, capabilities } : {}),
        }
    void action(
      user ? `/admin/users/${user.id}` : '/admin/users',
      user ? 'PUT' : 'POST',
      body,
    ).then((success) => setFailed(!success))
  }
  return (
    <Form onSubmit={submit} className="flex flex-col gap-5" aria-busy={busy}>
      <FieldSet disabled={busy} className="min-w-0 flex flex-col gap-5">
        {!user && (
          <Field>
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
        {user && (
          <Field>
            <FieldLabel>Account email</FieldLabel>
            <Input value={user.email ?? 'Not set'} readOnly />
            <p className="text-xs text-muted-foreground">
              They change their email address and password themselves, under
              Account and security.
            </p>
          </Field>
        )}
        {current.admin && (
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-medium">May do for all of Kloud</h3>
            <ServerPermissionTree
              admin={admin}
              capabilities={capabilities}
              onChange={(admin, capabilities) => {
                setAdmin(admin)
                setCapabilities(capabilities)
              }}
            />
          </section>
        )}
        {user && hasServer(current, 'projects.manage') && (
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-medium">Projects they can open</h3>
            {allProjects && (
              <p className="text-sm text-muted-foreground">
                {admin
                  ? 'Organization Administrators'
                  : 'Users with Manage all projects and project access'}{' '}
                can access every project. Saved memberships are retained.
              </p>
            )}
            {projects.map((project) => (
              <Field
                data-disabled={allProjects}
                orientation="horizontal"
                className="checkbox flex items-center gap-2"
                key={project.slug}
              >
                <Checkbox
                  checked={allProjects || selected.includes(project.slug)}
                  disabled={allProjects}
                  onCheckedChange={(checked) =>
                    setSelected(
                      checked === true
                        ? [...selected, project.slug]
                        : selected.filter((slug) => slug !== project.slug),
                    )
                  }
                />
                <FieldLabel>{project.name}</FieldLabel>
              </Field>
            ))}
            {!projects.length && (
              <p className="text-sm text-muted-foreground">
                No projects available.
              </p>
            )}
          </section>
        )}
        {user && (
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-medium">This account</h3>
            {user.invited ? (
              <p className="text-sm text-muted-foreground">
                Invited. They can sign in here once they accept the invitation.
              </p>
            ) : (
              <Field
                data-disabled={current.id === user.id}
                orientation="horizontal"
                className="checkbox flex items-center gap-2"
              >
                <Checkbox
                  checked={disabled}
                  disabled={current.id === user.id}
                  onCheckedChange={(checked) => setDisabled(checked === true)}
                />
                <FieldLabel>Turned off, cannot sign in here</FieldLabel>
              </Field>
            )}
            {current.id === user.id && (
              <p className="text-xs text-muted-foreground">
                You cannot turn off your own account.
              </p>
            )}
          </section>
        )}
      </FieldSet>
      <ErrorMessage message={failed ? error : ''} />
      <DialogFooter className="flex-wrap border-t border-border pt-4">
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={busy || !changed}>
          {busy ? 'Saving…' : user ? 'Save' : 'Invite'}
        </Button>
      </DialogFooter>
    </Form>
  )
}
