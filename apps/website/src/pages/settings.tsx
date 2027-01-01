import { SearchSelect } from '../components/ui/search-select'
import { Link, useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { api, hasServer, type Project } from '../api'
import { AppearanceSettings } from '../appearance'
import { ErrorMessage, useLive } from '../components'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { Button, Input } from '../components/ui/controls'
import { Form } from '../components/ui/form'
import { Field, FieldLabel } from '../components/ui/field'
import { Inventory } from '../container-inventory'
import { DnsProviders } from '../dns'
import { GitConnectionsAdmin } from '../git-connections-admin'
import { OrganizationSwitcher } from '../organization-switcher'
import { activeTab, Nothing, Page, Row, RowList, Section } from '../page'
import { Pm2Inventory } from '../pm2'
import { canManageKloud } from '../shell'
import { useAction } from '../use-action'
import { ownSpace, useWorkspace } from '../workspace'
import { GitExceptions } from './git-exceptions'
import { Accounts, SpaceCards, SpaceForm, type SpaceList } from './people'
import { SpaceUsage } from './space-usage'

export function SettingsPage() {
  const { user, space, spaceName, refresh, choose } = useWorkspace()
  const navigate = useNavigate()
  const [turn, setTurn] = useState(0)
  const { data } = useLive<SpaceList>(
    space === ownSpace ? null : '/spaces',
    turn,
  )
  const action = useAction(refresh)
  const { confirm, confirmationDialog } = useConfirmation()
  const row = data?.spaces.find((item) => item.id === space)
  return (
    <Page title="Settings">
      {confirmationDialog}
      <ErrorMessage message={action.error} />
      <RowList>
        <Row
          title="Your account"
          detail={`Signed in as ${user.username}. Password, passkeys and the second step at sign in.`}
        >
          <Button asChild>
            <Link to="/account/security">Open</Link>
          </Button>
        </Row>
        {space === ownSpace && canManageKloud(user) && (
          <Row
            title="Manage Kloud"
            detail="Spaces, accounts and containers of the whole installation."
          >
            <Button asChild>
              <Link to="/manage">Open</Link>
            </Button>
          </Row>
        )}
      </RowList>
      {space === ownSpace && user.admin && (
        <SpaceName key={spaceName} name={spaceName} onSaved={refresh} />
      )}
      <AppearanceSettings user={user} onSaved={refresh} />
      {row &&
        (data!.can_manage ? (
          <>
            <Section title={`What ${spaceName} can use`}>
              <SpaceForm
                key={row.id}
                space={row}
                onSaved={() => {
                  setTurn((n) => n + 1)
                  refresh()
                }}
              />
              <p className="text-[13px] text-muted-foreground">
                Changes apply from the next deployment on. What already runs is
                not stopped.
              </p>
            </Section>
            <Section
              title="Delete this space"
              description={
                row.projects.length
                  ? 'Delete its apps and projects first, so that nothing keeps running unseen.'
                  : 'People lose access to it. Their accounts stay.'
              }
              action={
                !row.projects.length && (
                  <Button
                    variant="destructive"
                    disabled={!!action.busy}
                    onClick={async () => {
                      if (
                        await confirm({
                          title: `Delete ${row.name}?`,
                          description: 'This cannot be undone.',
                          actionLabel: 'Delete space',
                          variant: 'destructive',
                        })
                      )
                        void action.run('delete', async () => {
                          await api(`/spaces/${row.id}`, 'DELETE')
                          choose(ownSpace)
                          await navigate({ to: '/people' })
                        })
                    }}
                  >
                    Delete space
                  </Button>
                )
              }
            >
              {null}
            </Section>
          </>
        ) : (
          <Section title="What you can use">
            <SpaceUsage space={row} />
          </Section>
        ))}
    </Page>
  )
}

function SpaceName({ name, onSaved }: { name: string; onSaved: () => void }) {
  const [value, setValue] = useState(name)
  const { busy, error, run } = useAction(onSaved)
  const wanted = value.trim()
  return (
    <Section title="Name of this space">
      <Form
        layout="inline"
        onSubmit={(event) => {
          event.preventDefault()
          void run('name', () =>
            api('/organizations/current', 'PATCH', { name: wanted }),
          )
        }}
      >
        <Field className="w-sm max-w-full">
          <FieldLabel>Name</FieldLabel>
          <Input
            required
            maxLength={100}
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        </Field>
        <Button type="submit" disabled={!!busy || !wanted || wanted === name}>
          Save
        </Button>
      </Form>
      <ErrorMessage message={error} />
    </Section>
  )
}

export function IntegrationsPage({ tab: wanted }: { tab?: string }) {
  const { user, space, projects } = useWorkspace()
  const own = space === ownSpace
  const shared = own && hasServer(user, 'dns.manage')
  const managed = projects.filter((item) => item.can_manage)
  const tabs = [
    { id: 'git', label: 'GitHub and Forgejo' },
    ...(shared || managed.length
      ? [{ id: 'cloudflare', label: 'Cloudflare' }]
      : []),
  ]
  const tab = activeTab(tabs, wanted)
  const { data: all } = useLive<Project[]>(shared ? '/projects' : null)
  const [chosen, setChosen] = useState('')
  useEffect(() => setChosen(''), [space])
  const scope = chosen || (shared ? '' : managed[0]?.slug)
  return (
    <Page title="Integrations" tabs={tabs} tab={tab}>
      {tab === 'git' &&
        (own && hasServer(user, 'git.manage') ? (
          <>
            <GitConnectionsAdmin user={user} />
            <GitExceptions />
          </>
        ) : (
          <Nothing title="Connect GitHub or Forgejo while you add an app">
            <p className="max-w-[60ch] text-[13px] text-muted-foreground">
              Paste the link of the repository. Kloud checks whether it can read
              it, and helps you connect when it cannot.
            </p>
            <Button asChild variant="primary">
              <Link to="/apps/new" search={{ kind: 'git' }}>
                Paste a repository link
              </Link>
            </Button>
          </Nothing>
        ))}
      {tab === 'cloudflare' && (
        <>
          <div className="flex flex-wrap items-end justify-between gap-3">
            {managed.length + (shared ? 1 : 0) > 1 ? (
              <Field className="max-w-sm">
                <FieldLabel>Accounts for</FieldLabel>
                <SearchSelect
                  value={scope}
                  onChange={(event) => setChosen(event.target.value)}
                >
                  {shared && <option value="">All of Kloud</option>}
                  {managed.map((item) => (
                    <option key={item.slug} value={item.slug}>
                      {item.name}
                    </option>
                  ))}
                </SearchSelect>
              </Field>
            ) : (
              <span />
            )}
            {!!managed.length && (
              <Button asChild variant="primary">
                <Link to="/connect/cloudflare">Connect Cloudflare</Link>
              </Button>
            )}
          </div>
          <DnsProviders
            key={scope}
            project={scope || undefined}
            projects={all ?? (managed as unknown as Project[])}
          />
        </>
      )}
    </Page>
  )
}

export function ManagePage({ tab: wanted }: { tab?: string }) {
  const { user } = useWorkspace()
  const [turn, setTurn] = useState(0)
  const action = useAction(() => setTurn((n) => n + 1))
  const inventory = hasServer(user, 'inventory.manage')
  const { data: projects } = useLive<Project[]>(inventory ? '/projects' : null)
  const tabs = [
    ...(hasServer(user, 'projects.manage')
      ? [{ id: 'spaces', label: 'Spaces' }]
      : []),
    ...(hasServer(user, 'users.manage')
      ? [{ id: 'accounts', label: 'Accounts' }]
      : []),
    ...(inventory ? [{ id: 'containers', label: 'Assign containers' }] : []),
    { id: 'organization', label: 'Organization' },
  ]
  const tab = activeTab(tabs, wanted)
  return (
    <Page title="Manage Kloud" tabs={tabs} tab={tab}>
      <ErrorMessage message={action.error} />
      {tab === 'spaces' && <SpaceCards />}
      {tab === 'accounts' && <Accounts />}
      {tab === 'containers' && (
        <>
          <Inventory
            revision={turn}
            projects={projects ?? []}
            action={(path, method, body) =>
              action.run('assign', () => api(path, method, body))
            }
          />
          <Pm2Inventory projects={projects ?? []} />
        </>
      )}
      {tab === 'organization' && <OrganizationSwitcher admin={user.admin} />}
    </Page>
  )
}
