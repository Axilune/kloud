import { useState, type FormEvent } from 'react'
import { ExternalLink } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { dnsActions, dnsTypes } from '@kloud/protocol/dns'
import { api, type Project } from './api'
import { cloudflareTokenUrl, TunnelPermissionNote } from './cloudflare-links'
import { ErrorMessage } from './components'
import { Button, Checkbox, Input, NativeSelect } from './components/ui/controls'
import { Card, CardContent, CardHeader, CardTitle } from './components/ui/card'
import { Field, FieldDescription, FieldLabel } from './components/ui/field'
import { Form } from './components/ui/form'

interface Zone {
  id: string
  name: string
}

/** The page behind the link that is sent to someone with their own domains. */
export function CloudflareConnect({
  projects,
  initial,
}: {
  projects: Project[]
  initial?: string
}) {
  const manageable = projects.filter((item) => item.can_manage_access)
  const [project, setProject] = useState(
      manageable.find((item) => item.slug === initial)?.slug ??
        manageable[0]?.slug ??
        '',
    ),
    [provider, setProvider] = useState(''),
    [zones, setZones] = useState<Zone[]>(),
    [chosen, setChosen] = useState<string[]>([]),
    [done, setDone] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const base = `/projects/${project}/dns/providers`
  async function act(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to connect Cloudflare')
    } finally {
      setBusy(false)
    }
  }
  function connect(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = e.currentTarget
    const token = String(new FormData(form).get('token')).trim()
    void act(async () => {
      // A second attempt after a failed domain search reuses the connection.
      let id = provider
      if (!id) {
        id = (
          await api<{ id: string }>(base, 'POST', { name: 'Cloudflare', token })
        ).id
        setProvider(id)
        form.reset()
      }
      const found = await api<Zone[]>(`${base}/${id}/discover`, 'POST')
      setZones(found)
      setChosen(found.map((zone) => zone.id))
    })
  }
  const allow = () =>
    act(async () => {
      for (const zone of chosen)
        await api(
          `${base}/${provider}/zones/${zone}/projects/${project}`,
          'PUT',
          {
            rules: [
              {
                kind: 'zone',
                target: null,
                types: [...dnsTypes],
                actions: [...dnsActions],
              },
            ],
          },
        )
      setDone(true)
    })
  return (
    <section className="admin-content flex max-w-2xl flex-col gap-5">
      <h1>Connect your Cloudflare domains</h1>
      {!manageable.length ? (
        <p className="text-muted-foreground">
          You need to manage a project before you can add domains to it. Ask the
          person who sent you this link to make you a project administrator,
          then open it again.
        </p>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h2>
                {done
                  ? 'Your domains are ready'
                  : zones
                    ? 'Choose domains'
                    : 'Create a token and paste it here'}
              </h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <ErrorMessage message={error} />
            {done ? (
              <Button asChild>
                <Link
                  to="/projects/$projectSlug/dns"
                  params={{ projectSlug: project }}
                >
                  Manage DNS records
                </Link>
              </Button>
            ) : zones ? (
              <>
                <p className="text-sm text-muted-foreground">
                  People who manage this project can edit the DNS records of the
                  domains you select.
                </p>
                {!zones.length && (
                  <p>This token has no domains. Add one in Cloudflare first.</p>
                )}
                {zones.map((zone) => (
                  <Field key={zone.id} orientation="horizontal">
                    <Checkbox
                      id={`zone-${zone.id}`}
                      checked={chosen.includes(zone.id)}
                      onCheckedChange={(value) =>
                        setChosen((current) =>
                          value === true
                            ? [...current, zone.id]
                            : current.filter((id) => id !== zone.id),
                        )
                      }
                    />
                    <FieldLabel htmlFor={`zone-${zone.id}`}>
                      {zone.name}
                    </FieldLabel>
                  </Field>
                ))}
                <Button
                  disabled={busy || !chosen.length}
                  onClick={() => void allow()}
                >
                  Use these domains
                </Button>
              </>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">
                  The button opens Cloudflare with the right permissions already
                  selected. There, choose Continue to summary, then Create
                  Token, and copy it. You can limit it to some domains first.
                </p>
                <Button asChild variant="outline">
                  <a
                    href={cloudflareTokenUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Create token in Cloudflare
                    <ExternalLink data-icon="inline-end" aria-hidden="true" />
                  </a>
                </Button>
                <TunnelPermissionNote />
                <Form className="flex flex-col gap-4" onSubmit={connect}>
                  <Field>
                    <FieldLabel htmlFor="cloudflare-project">
                      Project
                    </FieldLabel>
                    <NativeSelect
                      id="cloudflare-project"
                      value={project}
                      disabled={!!provider}
                      onChange={(e) => setProject(e.target.value)}
                    >
                      {manageable.map((item) => (
                        <option key={item.slug} value={item.slug}>
                          {item.name}
                        </option>
                      ))}
                    </NativeSelect>
                  </Field>
                  {!provider && (
                    <Field>
                      <FieldLabel htmlFor="cloudflare-token">
                        Cloudflare token
                      </FieldLabel>
                      <Input
                        id="cloudflare-token"
                        name="token"
                        type="password"
                        autoComplete="off"
                        required
                      />
                      <FieldDescription>
                        Stored encrypted, used only for this project, and never
                        shown again.
                      </FieldDescription>
                    </Field>
                  )}
                  <Button disabled={busy}>
                    {provider ? 'Find domains again' : 'Find my domains'}
                  </Button>
                </Form>
              </>
            )}
          </CardContent>
        </Card>
      )}
    </section>
  )
}
