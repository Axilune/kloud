import { Link } from '@tanstack/react-router'
import { ExternalLink, Lock } from 'lucide-react'
import { useState, type FormEvent, type ReactNode } from 'react'
import { dnsActions, dnsTypes } from '@kloud/protocol/dns'
import { cn } from '@/lib/utils'
import { api, type Project } from './api'
import { cloudflareTokenUrl, TunnelPermissionNote } from './cloudflare-links'
import { ErrorMessage } from './components'
import { StateIcon } from './components/state-mark'
import { Card } from './components/ui/card'
import { Button, Checkbox, Input } from './components/ui/controls'
import { Field, FieldLabel } from './components/ui/field'
import { Form } from './components/ui/form'
import { SearchSelect } from './components/ui/search-select'
import { Columns, Section } from './page'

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
  if (!manageable.length)
    return (
      <p className="max-w-[60ch] text-muted-foreground">
        You need to manage a project before you can add domains to it. Ask the
        person who sent you this link to make you a project administrator, then
        open it again.
      </p>
    )
  const at = done ? 4 : zones ? 2 : provider ? 1 : 0
  return (
    <Columns
      side={
        <Section title="What Kloud gets">
          <Card>
            <ul className="m-0 flex list-none flex-col gap-2 p-0 text-[13px]">
              <Gets yes>Read your domains</Gets>
              <Gets yes>Read and change their DNS records</Gets>
              <Gets yes>Create tunnels, only if you add that yourself</Gets>
              <Gets>No billing, no account settings</Gets>
            </ul>
          </Card>
          <Card>
            <p className="flex items-start gap-2.5 text-[13px] text-muted-foreground">
              <Lock aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              The token is stored encrypted and used only for this project.
            </p>
          </Card>
        </Section>
      }
    >
      <ErrorMessage message={error} />
      <ol className="m-0 flex list-none flex-col p-0">
        <Stage
          title={at > 0 ? 'Made an access token' : 'Make an access token'}
          state={at > 0 ? 'done' : 'now'}
        >
          {at === 0 && (
            <>
              <p className="text-[13px] text-muted-foreground">
                The button opens Cloudflare with the right permissions already
                selected. There, choose Continue to summary, then Create Token,
                and copy it. You can limit it to some domains first.
              </p>
              <Button asChild className="self-start">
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
            </>
          )}
        </Stage>
        <Stage
          title={at > 1 ? 'The token works' : 'Paste it here'}
          state={at > 1 ? 'done' : 'now'}
        >
          {at < 2 && (
            <Form className="flex flex-col gap-4" onSubmit={connect}>
              <Field>
                <FieldLabel htmlFor="cloudflare-project">Project</FieldLabel>
                <SearchSelect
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
                </SearchSelect>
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
                </Field>
              )}
              <Button variant="primary" className="self-start" disabled={busy}>
                {busy
                  ? 'Looking…'
                  : provider
                    ? 'Find domains again'
                    : 'Find my domains'}
              </Button>
            </Form>
          )}
        </Stage>
        <Stage
          title={done ? 'Chose your domains' : 'Choose your domains'}
          state={done ? 'done' : at === 2 ? 'now' : 'later'}
        >
          {at === 2 && (
            <>
              <p className="text-[13px] text-muted-foreground">
                Kloud only changes the ones you tick here. Their records stay as
                they are. People who manage this project can edit them.
              </p>
              {zones && !zones.length && (
                <p>This token has no domains. Add one in Cloudflare first.</p>
              )}
              {!!zones?.length && (
                <div className="divide-y divide-border rounded-xl border border-border bg-card">
                  {zones.map((zone) => (
                    <Field
                      key={zone.id}
                      orientation="horizontal"
                      className="px-[18px] py-3"
                    >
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
                </div>
              )}
              <Button
                variant="primary"
                className="self-start"
                disabled={busy || !chosen.length}
                onClick={() => void allow()}
              >
                {busy
                  ? 'Connecting…'
                  : chosen.length
                    ? `Connect ${chosen.length} domain${chosen.length === 1 ? '' : 's'}`
                    : 'Connect'}
              </Button>
            </>
          )}
        </Stage>
        {done && (
          <Stage title="Your domains are ready" state="done">
            <Button asChild className="self-start">
              <Link to="/domains" search={{ tab: 'records', project }}>
                Manage DNS records
              </Link>
            </Button>
          </Stage>
        )}
      </ol>
    </Columns>
  )
}

/** One step, joined to the next one by a line. */
function Stage({
  title,
  state,
  children,
}: {
  title: string
  state: 'done' | 'now' | 'later'
  children?: ReactNode
}) {
  return (
    <li
      aria-current={state === 'now' ? 'step' : undefined}
      className="group/stage grid grid-cols-[22px_minmax(0,1fr)] gap-x-3.5"
    >
      <div className="flex flex-col items-center">
        <span
          className={cn(
            'grid size-[22px] shrink-0 place-items-center rounded-full border',
            state === 'now' ? 'border-primary' : 'border-control',
          )}
        >
          {state === 'done' ? (
            <StateIcon state="done" />
          ) : (
            state === 'now' && (
              <span className="size-2 rounded-full bg-primary" />
            )
          )}
        </span>
        <span className="w-px flex-1 bg-border group-last/stage:hidden" />
      </div>
      <div className="flex min-w-0 flex-col gap-3.5 pb-6">
        <h2
          className={cn(
            'text-[14px] leading-[22px] font-semibold',
            state === 'later' && 'text-muted-foreground',
          )}
        >
          {title}
          {state === 'done' && <span className="sr-only">, done</span>}
        </h2>
        {children}
      </div>
    </li>
  )
}
function Gets({ yes = false, children }: { yes?: boolean; children: string }) {
  return (
    <li className="flex items-baseline gap-2">
      <StateIcon state={yes ? 'done' : 'stopped'} />
      <span className="min-w-0">{children}</span>
    </li>
  )
}
