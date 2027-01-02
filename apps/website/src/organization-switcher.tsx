import { useState, type FormEvent } from 'react'
import { MailPlus, Plus } from 'lucide-react'
import {
  api,
  currentOrganization,
  switchOrganization,
  type Organization,
} from './api'
import { ErrorMessage, useLive } from './components'
import { CopyButton } from './components/copy-button'
import { Alert, AlertDescription } from './components/ui/alert'
import { Badge } from './components/ui/badge'
import { Card } from './components/ui/card'
import { Button, Checkbox, Input, Textarea } from './components/ui/controls'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from './components/ui/dialog'
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from './components/ui/field'
import { Form } from './components/ui/form'
import { Facts, Nothing, Row, RowList, Section } from './page'
import { useAction } from './use-action'

export function organizationSlug(name: string) {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/g, '')
}

type Metadata = {
  name: string
  slug?: string
  description: string
  website: string
}
function OrganizationFields({
  organization,
  busy,
  onSubmit,
}: {
  organization?: Organization
  busy: boolean
  onSubmit: (body: Metadata) => void
}) {
  const [name, setName] = useState(organization?.name ?? '')
  const [slug, setSlug] = useState('')
  const [editedSlug, setEditedSlug] = useState(false)
  const [description, setDescription] = useState(
    organization?.description ?? '',
  )
  const [website, setWebsite] = useState(organization?.website ?? '')
  const changed =
    !organization ||
    name !== organization.name ||
    description !== (organization.description ?? '') ||
    website !== (organization.website ?? '')
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    onSubmit({
      name,
      description,
      website,
      ...(!organization && editedSlug ? { slug } : {}),
    })
  }
  return (
    <Form onSubmit={submit} className="gap-4">
      <FieldGroup className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel>Name</FieldLabel>
          <Input
            name="name"
            required
            maxLength={100}
            disabled={busy}
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              if (!editedSlug) setSlug(organizationSlug(event.target.value))
            }}
          />
        </Field>
        <Field>
          <FieldLabel>Website</FieldLabel>
          <Input
            name="website"
            type="url"
            maxLength={2048}
            disabled={busy}
            placeholder="https://example.com"
            value={website}
            onChange={(event) => setWebsite(event.target.value)}
          />
        </Field>
      </FieldGroup>
      {!organization && (
        <Field>
          <FieldLabel>Short name in addresses</FieldLabel>
          <Input
            name="slug"
            pattern="[a-z0-9]+(-[a-z0-9]+)*"
            maxLength={63}
            disabled={busy}
            value={slug}
            onChange={(event) => {
              setEditedSlug(true)
              setSlug(event.target.value)
            }}
          />
          <FieldDescription>
            Made from the name. It cannot be changed later. If you leave it as
            it is and it is taken, it gets a number.
          </FieldDescription>
        </Field>
      )}
      <Field>
        <FieldLabel>Description</FieldLabel>
        <Textarea
          name="description"
          className="font-sans"
          rows={2}
          maxLength={1000}
          disabled={busy}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
        />
      </Field>
      <Button
        variant={organization ? 'secondary' : 'primary'}
        disabled={busy || !changed}
        type="submit"
      >
        {busy ? 'Saving…' : organization ? 'Save' : 'Create organization'}
      </Button>
    </Form>
  )
}

/** The name and description of the organization that is open. */
export function ThisOrganization({ admin }: { admin: boolean }) {
  const [turn, setTurn] = useState(0)
  const { data, error } = useLive<Organization>('/organizations/current', turn)
  const action = useAction(() => setTurn((n) => n + 1))
  return (
    <Section title="This organization" action={admin && <InviteByEmail />}>
      <ErrorMessage message={error || action.error} />
      {data && (
        <Card>
          {admin ? (
            <OrganizationFields
              key={JSON.stringify([data.name, data.description, data.website])}
              organization={data}
              busy={!!action.busy}
              onSubmit={(body) =>
                void action.run('save', () =>
                  api('/organizations/current', 'PATCH', body),
                )
              }
            />
          ) : (
            <Facts
              items={[
                ['Name', data.name],
                !!data.description && ['Description', data.description],
                !!data.website && [
                  'Website',
                  <a
                    key="website"
                    href={data.website}
                    target="_blank"
                    rel="noreferrer"
                    className="text-primary hover:text-link-hover"
                  >
                    {data.website}
                  </a>,
                ],
              ]}
            />
          )}
          <div className="border-t border-border pt-4">
            <Facts
              items={[
                ['Short name in addresses', data.slug],
                !!data.api_url && [
                  'Address for connectors',
                  <span
                    key="api"
                    className="inline-flex items-center gap-1 font-mono text-[12.5px] break-all"
                  >
                    {data.api_url}
                    <CopyButton
                      size="icon-sm"
                      text={data.api_url}
                      label="Copy the address for connectors"
                    />
                  </span>,
                ],
              ]}
            />
          </div>
        </Card>
      )}
    </Section>
  )
}

/** Only organizations associated with the signed-in account are offered. */
export function YourOrganizations({ admin }: { admin: boolean }) {
  const { data, error } = useLive<Organization[]>('/organizations')
  const organizations = Array.isArray(data) ? data : []
  return (
    <Section
      title="Your organizations"
      description="Each has its own servers, apps and people. You use the same account everywhere."
      action={admin && <CreateOrganization />}
    >
      <ErrorMessage message={error} />
      {!!organizations.length && (
        <RowList>
          {organizations.map((item) => (
            <Row key={item.slug} title={item.name} detail={item.description}>
              {item.slug === currentOrganization() ? (
                <Badge variant="secondary">Open</Badge>
              ) : (
                <Button
                  size="sm"
                  aria-label={`Switch to ${item.name}`}
                  onClick={() => switchOrganization(item.slug)}
                >
                  Switch
                </Button>
              )}
            </Row>
          ))}
        </RowList>
      )}
      {data && !organizations.length && (
        <Nothing title="No organizations yet">
          <p className="text-[13px] text-muted-foreground">
            Accept an invitation to see one here.
          </p>
        </Nothing>
      )}
    </Section>
  )
}

function CreateOrganization() {
  const { busy, error, run } = useAction()
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button size="sm">
          <Plus aria-hidden="true" />
          Create organization
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader className="pr-6">
          <DialogTitle>Create organization</DialogTitle>
          <DialogDescription>
            It starts empty, with servers, apps and people of its own. You
            become its administrator.
          </DialogDescription>
        </DialogHeader>
        <ErrorMessage message={error} />
        <OrganizationFields
          busy={!!busy}
          onSubmit={(body) =>
            void run('create', async () =>
              switchOrganization(
                (await api<Organization>('/organizations', 'POST', body)).slug,
              ),
            )
          }
        />
      </DialogContent>
    </Dialog>
  )
}

function InviteByEmail() {
  const { busy, error, setError, run } = useAction()
  const [admin, setAdmin] = useState(false)
  const [made, setMade] = useState<{
    invitationUrl: string
    email: string
    sent: boolean
  }>()
  function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const email = new FormData(event.currentTarget).get('email')
    setMade(undefined)
    void run('invite', async () =>
      setMade(
        await api('/organizations/invitations', 'POST', { email, admin }),
      ),
    )
  }
  return (
    <Dialog
      onOpenChange={() => {
        setMade(undefined)
        setAdmin(false)
        setError('')
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm">
          <MailPlus aria-hidden="true" />
          Invite by email
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader className="pr-6">
          <DialogTitle>Invite by email</DialogTitle>
          <DialogDescription>
            They accept with the account that they have, or make one. This does
            not give access to any project yet.
          </DialogDescription>
        </DialogHeader>
        <Form onSubmit={invite} className="gap-4">
          <Field>
            <FieldLabel>Email address</FieldLabel>
            <Input
              type="email"
              name="email"
              required
              maxLength={254}
              autoComplete="email"
              disabled={!!busy}
            />
          </Field>
          <Field orientation="horizontal">
            <Checkbox
              checked={admin}
              onCheckedChange={(value) => setAdmin(value === true)}
              disabled={!!busy}
            />
            <FieldLabel>Organization administrator</FieldLabel>
          </Field>
          <ErrorMessage message={error} />
          <Button variant="primary" disabled={!!busy} type="submit">
            {busy ? 'Inviting…' : 'Create invitation'}
          </Button>
        </Form>
        {made && (
          <Alert role="status">
            <AlertDescription>
              <p>
                {made.sent
                  ? `Invitation sent to ${made.email}.`
                  : `Invitation created for ${made.email}. Send them this link.`}
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <code className="min-w-0 flex-1 text-[13px] break-all">
                  {made.invitationUrl}
                </code>
                <CopyButton
                  variant="secondary"
                  size="sm"
                  text={made.invitationUrl}
                  label="Copy the invitation link"
                  onError={setError}
                >
                  Copy link
                </CopyButton>
              </div>
            </AlertDescription>
          </Alert>
        )}
      </DialogContent>
    </Dialog>
  )
}
