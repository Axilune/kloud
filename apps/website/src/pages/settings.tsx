import { Link, useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { api, currentOrganization, hasServer, type Project } from '../api'
import { AppearanceSettings } from '../appearance'
import { ErrorMessage, useLive } from '../components'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { Button, Input } from '../components/ui/controls'
import { Form } from '../components/ui/form'
import { Field, FieldLabel } from '../components/ui/field'
import { Inventory } from '../container-inventory'
import { OrganizationSwitcher } from '../organization-switcher'
import { activeTab, Page, Row, RowList, Section } from '../page'
import { Pm2Inventory } from '../pm2'
import { canManageKloud } from '../shell'
import { useAction } from '../use-action'
import { ownSpace, useWorkspace } from '../workspace'
import { Accounts, SpaceCards, SpaceForm, type SpaceList } from './people'
import { SpaceUsage } from './space-usage'
import { Updates } from './updates'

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
          detail={`Signed in as ${user.email ?? user.username}. Your name, password, passkeys and the second step at sign in.`}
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

export function ManagePage({ tab: wanted }: { tab?: string }) {
  const { user } = useWorkspace()
  const [turn, setTurn] = useState(0)
  const action = useAction(() => setTurn((n) => n + 1))
  const inventory = hasServer(user, 'inventory.manage')
  const operator = user.admin && currentOrganization() === 'default'
  const { data: projects } = useLive<Project[]>(inventory ? '/projects' : null)
  const tabs = [
    ...(hasServer(user, 'projects.manage')
      ? [{ id: 'spaces', label: 'Spaces' }]
      : []),
    ...(hasServer(user, 'users.manage')
      ? [{ id: 'accounts', label: 'Accounts' }]
      : []),
    ...(inventory ? [{ id: 'containers', label: 'Assign containers' }] : []),
    ...(operator ? [{ id: 'updates', label: 'Versions and updates' }] : []),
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
      {tab === 'updates' && <Updates />}
      {tab === 'organization' && <OrganizationSwitcher admin={user.admin} />}
    </Page>
  )
}
