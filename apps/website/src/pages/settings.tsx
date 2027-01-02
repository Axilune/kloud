import { Link, useNavigate } from '@tanstack/react-router'
import { ChevronRight, Info, Lock, Shield, type LucideIcon } from 'lucide-react'
import { useState } from 'react'
import {
  api,
  canBrowseConnectors,
  currentOrganization,
  hasServer,
  isOperator,
  type Connector,
  type Project,
} from '../api'
import { AppearanceSettings } from '../appearance'
import { ErrorMessage, useLive } from '../components'
import { Card } from '../components/ui/card'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { Button, Input } from '../components/ui/controls'
import { Field, FieldLabel } from '../components/ui/field'
import { Form } from '../components/ui/form'
import { InviteButton } from '../components/users'
import { Inventory } from '../container-inventory'
import { useKloudVersion, versionName } from '../kloud-version'
import { ThisOrganization, YourOrganizations } from '../organization-switcher'
import { activeTab, Columns, Facts, Page, Section } from '../page'
import { Pm2Inventory } from '../pm2'
import { canManageKloud } from '../shell'
import { useAction } from '../use-action'
import { ago, ownSpace, useWorkspace } from '../workspace'
import {
  AllAccounts,
  SpaceCards,
  SpaceForm,
  useAccounts,
  type SpaceList,
} from './people'
import { memory, SpaceUsage, type SpaceRow } from './space-usage'
import { Updates } from './updates'

export function SettingsPage() {
  const { user, space, spaceName, refresh, choose } = useWorkspace()
  const navigate = useNavigate()
  const [turn, setTurn] = useState(0)
  const own = space === ownSpace
  const { data } = useLive<SpaceList>(own ? null : '/spaces', turn)
  const action = useAction(refresh)
  const { confirm, confirmationDialog } = useConfirmation()
  const row = data?.spaces.find((item) => item.id === space)
  return (
    <Page title="Settings" lead="For you and for this space.">
      {confirmationDialog}
      <ErrorMessage message={action.error} />
      <Columns
        side={
          <>
            {own ? <OwnFacts /> : row && <SpaceFacts space={row} />}
            <Section title="More">
              <nav
                aria-label="More settings"
                className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card"
              >
                <More
                  to="/account/security"
                  icon={Lock}
                  title="Your account"
                  detail="Name, email, passkeys and sign in"
                />
                {own && canManageKloud(user) && (
                  <More
                    to="/manage"
                    icon={Shield}
                    title="Manage Kloud"
                    detail="Organization, accounts and updates"
                  />
                )}
                <More
                  to="/about"
                  icon={Info}
                  title="About Kloud"
                  detail="Version and releases"
                />
              </nav>
            </Section>
          </>
        }
      >
        <AppearanceSettings user={user} onSaved={refresh} />
        {own && user.admin && (
          <SpaceName key={spaceName} name={spaceName} onSaved={refresh} />
        )}
        {row && !data!.can_manage && (
          <Section title="How much is used">
            <SpaceUsage space={row} />
          </Section>
        )}
      </Columns>
      {row && data!.can_manage && (
        <>
          <Section
            title={`What ${spaceName} can use`}
            description="Changes apply from the next deployment on. What already runs is not stopped."
          >
            <SpaceForm
              key={row.id}
              space={row}
              onSaved={() => {
                setTurn((n) => n + 1)
                refresh()
              }}
            />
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
      )}
    </Page>
  )
}

function More({
  to,
  icon: Icon,
  title,
  detail,
}: {
  to: string
  icon: LucideIcon
  title: string
  detail: string
}) {
  return (
    <Link
      to={to}
      className="flex items-center gap-3.5 px-[18px] py-[13px] -outline-offset-2 hover:bg-hover"
    >
      <Icon
        aria-hidden="true"
        className="size-[18px] shrink-0 text-muted-foreground"
      />
      <span className="min-w-0 flex-1">
        <span className="block font-semibold">{title}</span>
        <span className="mt-0.5 block text-[13px] text-muted-foreground">
          {detail}
        </span>
      </span>
      <ChevronRight
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground"
      />
    </Link>
  )
}

function OwnFacts() {
  const { user, apps } = useWorkspace()
  const { data: servers } = useLive<Connector[]>(
    canBrowseConnectors(user) ? '/connectors' : null,
  )
  const names = servers?.filter((item) => !item.revoked).map((i) => i.name)
  return (
    <Section title="What you can use">
      <Card>
        <Facts
          items={[
            !!names && [
              'Servers',
              names.length > 4
                ? `${names.length} servers`
                : names.join(', ') || 'None yet',
            ],
            ['Apps', `${apps.length}`],
            ['You are', user.admin ? 'Administrator' : 'Member'],
          ]}
        />
      </Card>
    </Section>
  )
}
function SpaceFacts({ space }: { space: SpaceRow }) {
  const { limits } = space
  return (
    <Section title="What you can use">
      <Card>
        <Facts
          items={[
            [
              'Servers',
              space.servers.map((item) => item.name).join(', ') || 'None yet',
            ],
            [
              'Memory',
              limits.trusted ? 'No limit' : memory(limits.memory_mb ?? 0),
            ],
            [
              'Processor',
              limits.trusted ? 'No limit' : `${limits.cpus ?? 0} cores`,
            ],
            [
              'Domains',
              [
                ...(limits.domains ?? []),
                ...(limits.trusted || limits.own_domains ? ['Your own'] : []),
              ].join(', ') || 'None',
            ],
          ]}
        />
      </Card>
    </Section>
  )
}

function SpaceName({ name, onSaved }: { name: string; onSaved: () => void }) {
  const [value, setValue] = useState(name)
  const { busy, error, run } = useAction(onSaved)
  const wanted = value.trim()
  return (
    <Section title="This space">
      <Card>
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
            <FieldLabel>Name of this space</FieldLabel>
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
      </Card>
    </Section>
  )
}

export function ManagePage({ tab: wanted }: { tab?: string }) {
  const { user } = useWorkspace()
  const [turn, setTurn] = useState(0)
  const action = useAction(() => setTurn((n) => n + 1))
  const inventory = hasServer(user, 'inventory.manage')
  const { data: projects } = useLive<Project[]>(inventory ? '/projects' : null)
  const from = useAccounts()
  const tabs = [
    { id: 'organization', label: 'Organization' },
    ...(isOperator(user)
      ? [{ id: 'updates', label: 'Versions and updates' }]
      : []),
    ...(inventory ? [{ id: 'containers', label: 'Assign containers' }] : []),
    ...(from.may ? [{ id: 'accounts', label: 'Accounts' }] : []),
    ...(hasServer(user, 'projects.manage')
      ? [{ id: 'spaces', label: 'Spaces' }]
      : []),
  ]
  const tab = activeTab(tabs, wanted)
  return (
    <Page
      title="Manage Kloud"
      lead="For whoever runs this Kloud."
      crumbs={[{ label: 'Settings', to: '/settings' }]}
      tabs={tabs}
      tab={tab}
      actions={tab === 'accounts' && <InviteButton {...from.tools} />}
    >
      <ErrorMessage message={action.error} />
      {tab === 'organization' && (
        <Columns side={<ThisKloud accounts={from.accounts?.length} />}>
          <ThisOrganization admin={user.admin} />
          <YourOrganizations admin={user.admin} />
        </Columns>
      )}
      {tab === 'updates' && <Updates />}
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
      {tab === 'accounts' && (
        <>
          {from.notice}
          <AllAccounts from={from} />
        </>
      )}
      {tab === 'spaces' && <SpaceCards spaces={from.spaces} />}
    </Page>
  )
}

function ThisKloud({ accounts }: { accounts?: number }) {
  const { user } = useWorkspace()
  const operator = isOperator(user)
  const { now } = useKloudVersion()
  const { data: servers } = useLive<Connector[]>(
    canBrowseConnectors(user) ? '/connectors' : null,
  )
  const { data: backup } = useLive<{
    settings: { enabled: boolean } | null
    backups: { state: string; finished: string | null }[]
  }>(operator ? '/kloud-backup' : null)
  const host = servers?.find((item) => item.runs_kloud)
  const last = backup?.backups?.find((item) => item.state === 'complete')
  return (
    <Section title="This Kloud">
      <Card>
        <Facts
          items={[
            !!now && [
              'Version',
              operator ? (
                <Link
                  key="version"
                  to="/manage"
                  search={{ tab: 'updates' }}
                  className="text-primary hover:text-link-hover"
                >
                  {versionName(now)}
                  {now.update && `, ${now.update} is ready`}
                </Link>
              ) : (
                versionName(now)
              ),
            ],
            !!host && ['Dashboard runs on', host.name],
            ['You opened it at', location.host],
            !!backup && [
              'Backed up',
              <Link
                key="backup"
                to="/backups"
                search={{ tab: 'kloud' }}
                className="text-primary hover:text-link-hover"
              >
                {last
                  ? ago(last.finished)
                  : backup.settings?.enabled
                    ? 'Not yet'
                    : 'Not set up'}
              </Link>,
            ],
            accounts !== undefined && ['Accounts', `${accounts}`],
            currentOrganization() !== 'default' && [
              'Organization',
              currentOrganization(),
            ],
          ]}
        />
      </Card>
    </Section>
  )
}
