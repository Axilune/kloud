import { Database } from 'lucide-react'
import { useState } from 'react'
import { api, type ProjectAccess, type ProjectMember } from './api'
import { ErrorMessage, useLive } from './components'
import { Button, Checkbox } from './components/ui/controls'
import { DialogFooter } from './components/ui/dialog'
import {
  Field,
  FieldDescription,
  FieldLabel,
  FieldSet,
} from './components/ui/field'
import { Form } from './components/ui/form'
import { SearchSelect } from './components/ui/search-select'
import { Row, RowList, Section } from './page'
import { Modal } from './pages/database-backups'
import { useAction } from './use-action'

const rights = [
  {
    capability: 'read',
    label: 'See it',
    detail: 'Its state, log and backups. Part of every other right.',
    verb: 'See',
  },
  {
    capability: 'manage',
    label: 'Run it',
    detail: 'Start, stop and change it. Adding one needs all databases.',
    verb: 'Run',
  },
  {
    capability: 'backup',
    label: 'Back it up',
    detail: 'Make backups, and set when they are made.',
    verb: 'Back up',
  },
  {
    capability: 'restore',
    label: 'Restore it',
    detail:
      'Put a backup back. Restoring from a file into a new database needs all databases.',
    verb: 'Restore',
  },
  {
    capability: 'destinations',
    label: 'Choose where backups go',
    detail: 'Change the places that all databases share.',
    verb: 'Choose the backup places of',
  },
  {
    capability: 'reveal',
    label: 'Show the login',
    detail: 'The address with its password. Deploying an app does not show it.',
    verb: 'Show the login of',
  },
] as const
interface DatabaseGrant {
  user_id: string
  /** Null is every database of the project. */
  resource: string | null
  capability: (typeof rights)[number]['capability']
}
type Right = Omit<DatabaseGrant, 'user_id'>
interface Resource {
  id: string
  name: string
}

/** In words, such as "See every database. Back up Data." */
function describe(grants: Right[], resources: Resource[]) {
  const implied = (grant: Right) =>
    grant.capability === 'read' &&
    grants.some(
      (other) =>
        other.capability !== 'read' && other.resource === grant.resource,
    )
  const sentences = rights.flatMap(({ capability, verb }) => {
    const found = grants.filter(
      (grant) => grant.capability === capability && !implied(grant),
    )
    if (found.some((grant) => grant.resource === null))
      return [`${verb} every database`]
    const names = found.flatMap(
      (grant) =>
        resources.find((item) => item.id === grant.resource)?.name ?? [],
    )
    return names.length ? [`${verb} ${names.join(', ')}`] : []
  })
  return sentences.length ? `${sentences.join('. ')}.` : 'Nothing yet'
}

/** What each person of a project may do with its databases. */
export function DatabaseAccess({
  project,
  resources,
}: {
  project: string
  resources: Resource[]
}) {
  const path = `/projects/${project}/databases/access/grants`
  const [refresh, setRefresh] = useState(0),
    [changing, setChanging] = useState<ProjectMember>()
  const { data: access, error: accessError } = useLive<ProjectAccess>(
    `/projects/${project}/access`,
  )
  const { data: grants, error } = useLive<DatabaseGrant[]>(path, refresh)
  const of = (member: ProjectMember) =>
    (grants ?? [])
      .filter((grant) => grant.user_id === member.id)
      .map(({ resource, capability }) => ({ resource, capability }))
  // Who manages the project has every right already.
  const members = access?.members.filter((member) => member.role !== 'admin')
  return (
    <Section
      title="Rights on databases"
      description="Who manages the project can do everything with its databases. Everyone else needs a right for it."
    >
      <ErrorMessage message={error || accessError} />
      {members && grants && (
        <RowList>
          {members.map((member) => (
            <Row
              key={member.id}
              icon={
                <Database
                  className="size-4 shrink-0 self-center text-muted-foreground"
                  aria-hidden="true"
                />
              }
              title={member.name}
              detail={describe(of(member), resources)}
            >
              <Button
                size="sm"
                aria-label={`Change database rights of ${member.name}`}
                onClick={() => setChanging(member)}
              >
                Change
              </Button>
            </Row>
          ))}
          {!members.length && (
            <Row
              title="Nobody needs one"
              detail="Everyone in this project manages it."
            />
          )}
        </RowList>
      )}
      {changing && (
        <RightsDialog
          path={path}
          member={changing}
          saved={of(changing)}
          resources={resources}
          onClose={() => setChanging(undefined)}
          onSaved={() => {
            setChanging(undefined)
            setRefresh((n) => n + 1)
          }}
        />
      )}
    </Section>
  )
}

function RightsDialog({
  path,
  member,
  saved,
  resources,
  onClose,
  onSaved,
}: {
  path: string
  member: ProjectMember
  saved: Right[]
  resources: Resource[]
  onClose: () => void
  onSaved: () => void
}) {
  // Kept for all databases at once, so choosing another one loses nothing.
  const [grants, setGrants] = useState(saved),
    // Starts where this person has rights, so that they do not look missing.
    [target, setTarget] = useState(
      saved.some((grant) => grant.resource === null)
        ? ''
        : (saved[0]?.resource ?? ''),
    )
  const action = useAction(onSaved)
  const resource = target || null
  const here = grants.filter((grant) => grant.resource === resource)
  const has = (capability: Right['capability']) =>
    here.some((grant) => grant.capability === capability)
  const more = here.some((grant) => grant.capability !== 'read')
  return (
    <Modal
      title={`What ${member.name} can do with databases`}
      description="Rights on all databases also count for those that are added later."
      onClose={() => !action.busy && onClose()}
    >
      <Form
        onSubmit={(event) => {
          event.preventDefault()
          void action.run('save', () =>
            api(path, 'PUT', { user_id: member.id, grants }),
          )
        }}
      >
        <ErrorMessage message={action.error} />
        <FieldSet disabled={!!action.busy} className="flex flex-col gap-4">
          <Field>
            <FieldLabel>For</FieldLabel>
            <SearchSelect
              value={target}
              onChange={(event) => setTarget(event.target.value)}
            >
              <option value="">All databases of this project</option>
              {resources.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </SearchSelect>
          </Field>
          {rights.map(({ capability, label, detail }) => {
            const shared = capability === 'destinations' && !!resource
            return (
              <Field key={capability} orientation="horizontal">
                <Checkbox
                  checked={has(capability) || (capability === 'read' && more)}
                  disabled={
                    (capability === 'read' && more) ||
                    (shared && !has(capability))
                  }
                  onCheckedChange={(checked) =>
                    setGrants(
                      checked
                        ? [...grants, { resource, capability }]
                        : grants.filter(
                            (grant) =>
                              grant.resource !== resource ||
                              grant.capability !== capability,
                          ),
                    )
                  }
                />
                <div className="min-w-0">
                  <FieldLabel>{label}</FieldLabel>
                  <FieldDescription>
                    {shared ? 'Only together for all databases.' : detail}
                  </FieldDescription>
                </div>
              </Field>
            )
          })}
        </FieldSet>
        <DialogFooter>
          <Button type="button" disabled={!!action.busy} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!!action.busy}>
            {action.busy ? 'Saving…' : 'Save'}
          </Button>
        </DialogFooter>
      </Form>
    </Modal>
  )
}
