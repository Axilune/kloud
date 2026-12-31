import { Link, useNavigate } from '@tanstack/react-router'
import { Separator } from '@/components/ui/separator'
import { markFieldInvalid } from '@/components/ui/field-control'
import { CardHeader, CardTitle, CardContent } from '@/components/ui/card'
import { cn } from '@/lib/utils'
import { FieldSet, Field, FieldLabel } from '@/components/ui/field'
import { Form } from '@/components/ui/form'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { EnvironmentEditor } from './environment-editor'
import { ComposeWatchFields } from './compose-watch-fields'
import { DeploymentPolicyFields } from './deployment-policy-fields'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Container,
  FileCode2,
  GitBranch,
  FolderUp,
  Server,
  Info,
  type LucideIcon,
} from 'lucide-react'
import {
  platformConfigSchema,
  type PlatformConfig,
} from '@kloud/protocol/platform'
import { api, type Project, type User } from './api'
import { usePolling, ErrorMessage } from './components'
import {
  newConfig,
  SourceFields,
  RuntimeFields,
  type Host,
} from './service-configuration'
import { Button, Input } from './components/ui/controls'
import { Card } from './components/ui/card'
import { CollapsibleSection } from './components/ui/collapsible'
import QuickTip from './components/quickTip'
import { Alert, AlertDescription } from './components/ui/alert'

type SourceKey = 'git' | 'upload' | 'image' | 'compose'
const sourceHelp: Record<SourceKey, string> = {
  git: 'After you pick a repository, Kloud lists the Compose files, Dockerfiles and static sites it finds. You choose one and can change every path.',
  upload:
    'Your files are kept in Kloud and served by NGINX. Publish again after changing them.',
  image:
    'Use a complete image reference, including its registry and tag or digest. Add credentials only for private registries.',
  compose:
    'Compose defines the stack’s runtime settings. Use image references here; choose Git repository for builds.',
}
const sources: {
  key: SourceKey
  title: string
  description: string
  icon: LucideIcon
  group: string
}[] = [
  {
    key: 'git',
    title: 'Git repository',
    description:
      'Deploy a Compose stack, a Dockerfile or a static site from GitHub or Forgejo.',
    icon: GitBranch,
    group: 'From your code',
  },
  {
    key: 'upload',
    title: 'Static site',
    description: 'Upload HTML files, a folder or a ZIP file.',
    icon: FolderUp,
    group: 'From your code',
  },
  {
    key: 'image',
    title: 'Docker image',
    description: 'Run an image from a registry.',
    icon: Container,
    group: 'From Docker',
  },
  {
    key: 'compose',
    title: 'Docker Compose',
    description: 'Paste a stack definition.',
    icon: FileCode2,
    group: 'From Docker',
  },
]
/** These sources are set up on the service page after it is created. */
const setupLater = (key: SourceKey | null) => key === 'git' || key === 'upload'
function sourceConfig(key: SourceKey): PlatformConfig['source'] {
  return key === 'compose'
    ? { type: 'compose', content: '' }
    : { type: 'image', image: '' }
}
function generatedSlug(name: string) {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100)
    .replace(/-+$/g, '')
}
function hostIssue(host: Host) {
  return !host.capabilities.includes('deploy')
    ? 'Deployments disabled'
    : !host.seen || Date.now() - Date.parse(host.seen) > 20000
      ? 'Disconnected'
      : null
}

export function ServiceCreatePage({
  user,
  projects,
  project,
  canCreate,
  canDeploy,
}: {
  user: User
  projects: Project[]
  project: string
  canCreate: boolean
  canDeploy: boolean
}) {
  const navigate = useNavigate()
  const [selected, setSelected] = useState<SourceKey | null>(null),
    [name, setName] = useState(''),
    [customSlug, setCustomSlug] = useState<string>(),
    [config, setConfig] = useState(newConfig)
  const drafts = useRef<Partial<Record<SourceKey, PlatformConfig['source']>>>(
    {},
  )
  const [error, setError] = useState(''),
    [fieldError, setFieldError] = useState(''),
    [busy, setBusy] = useState(false),
    [created, setCreated] = useState(false)
  const submitting = useRef(false),
    requestKey = useRef(crypto.randomUUID()),
    deploymentFingerprint = useRef(''),
    savedRevision = useRef<{ fingerprint: string; id: string } | null>(null)
  const nameField = useRef<HTMLInputElement>(null)
  const { data: hosts, error: hostError } = usePolling<Host[]>(
    canCreate && canDeploy ? `/projects/${project}/hosts` : null,
  )
  const slug = customSlug ?? generatedSlug(name)
  const source = sources.find((s) => s.key === selected) ?? sources[0]!
  const compose = selected === 'compose'
  const eligible = hosts?.filter((h) => !hostIssue(h)) ?? []
  useEffect(() => {
    if (!config.connector_id && eligible.length === 1)
      setConfig((value) => ({ ...value, connector_id: eligible[0]!.id }))
  }, [hosts, config.connector_id])
  useEffect(() => {
    if (selected) nameField.current?.focus()
  }, [selected])
  function choose(key: SourceKey) {
    if (selected) drafts.current[selected] = config.source
    setConfig((value) => ({
      ...value,
      source: drafts.current[key] ?? sourceConfig(key),
    }))
    setSelected(key)
    setError('')
    setFieldError('')
  }
  function change() {
    if (selected) drafts.current[selected] = config.source
    setSelected(null)
    setError('')
    setFieldError('')
    const previous = selected
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>(`[data-source-choice="${previous}"]`)
        ?.focus(),
    )
  }
  function reveal(title: string) {
    document
      .querySelector(`[data-settings-section="${title}"]`)
      ?.dispatchEvent(new Event('reveal-settings'))
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current || !selected) return
    const form = event.currentTarget
    if (setupLater(selected)) {
      if (!name.trim() || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
        setFieldError('Enter a service name and valid slug.')
        markFieldInvalid(
          !name.trim()
            ? nameField.current
            : form.querySelector('[name="slug"]'),
          'Enter a service name and valid slug.',
        )
        return
      }
      submitting.current = true
      setBusy(true)
      setError('')
      try {
        if (!created)
          await api(`/projects/${project}/services`, 'POST', {
            name,
            slug,
            type: 'application',
            description: '',
          })
        setCreated(true)
        await navigate({
          to: '/projects/$projectSlug/applications/$appSlug',
          params: { projectSlug: project, appSlug: slug },
          search: { setup: selected === 'git' ? 'repository' : 'upload' },
        })
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Unable to create service')
      } finally {
        submitting.current = false
        setBusy(false)
      }
      return
    }
    const wantsDeploy =
      (event.nativeEvent as SubmitEvent).submitter?.getAttribute(
        'data-deploy',
      ) === 'true'
    setError('')
    setFieldError('')
    if (!form.checkValidity()) {
      const input = form.querySelector<HTMLInputElement>(
        'input:invalid,textarea:invalid,select:invalid',
      )
      setFieldError(
        `${input?.labels?.[0]?.textContent?.trim() ?? 'Required field'}: ${input?.validationMessage ?? 'Check this value.'}`,
      )
      requestAnimationFrame(() => input?.focus())
      return
    }
    if (!slug) {
      reveal('Advanced settings')
      setFieldError('Enter a slug using letters or numbers.')
      requestAnimationFrame(() =>
        markFieldInvalid(
          form.querySelector('[name="slug"]'),
          'Enter a slug using letters or numbers.',
        ),
      )
      requestAnimationFrame(() =>
        form.querySelector<HTMLInputElement>('[name="slug"]')?.focus(),
      )
      return
    }
    const desired: PlatformConfig = {
      ...config,
      runtime: config.runtime,
    }
    if (canDeploy) {
      const parsed = platformConfigSchema.safeParse(desired)
      if (!parsed.success) {
        const issue = parsed.error.issues[0]!,
          path = issue.path.join('.')
        const section = path.includes('registry')
          ? 'Registry credentials'
          : path.startsWith('runtime')
            ? path.includes('environment')
              ? 'Environment and secrets'
              : path.includes('ports')
                ? 'Published ports'
                : path.includes('volumes')
                  ? 'Persistent volumes'
                  : path.includes('networks')
                    ? 'Networks'
                    : path.includes('healthcheck')
                      ? 'Health check'
                      : 'Resources and restart'
            : null
        if (section) reveal(section)
        const label =
          section ??
          (path === 'connector_id'
            ? 'Deployment host'
            : config.source.type === 'image'
              ? 'Image'
              : 'Compose definition')
        setFieldError(`${label}: ${issue.message}`)
        requestAnimationFrame(() => {
          const exact = Array.from(
            form.querySelectorAll<HTMLElement>('[data-config-path]'),
          ).find((element) => element.dataset.configPath === path)
          const target =
            exact ??
            (section
              ? document.querySelector<HTMLElement>(
                  `[data-settings-section="${section}"] input, [data-settings-section="${section}"] textarea`,
                )
              : path === 'connector_id'
                ? form.querySelector<HTMLElement>(
                    'button[aria-label^="Deploy to"]:not(:disabled)',
                  )
                : form.querySelector<HTMLElement>('[data-source-input]'))
          markFieldInvalid(target, issue.message)
          target?.focus()
        })
        return
      }
      if (!hosts?.some((h) => h.id === config.connector_id && !hostIssue(h))) {
        setFieldError('Choose a connected host with deployments enabled.')
        return
      }
    }
    submitting.current = true
    setBusy(true)
    try {
      if (!created) {
        await api(`/projects/${project}/services`, 'POST', {
          name,
          slug,
          type: compose ? 'compose' : 'application',
          description: '',
        })
        setCreated(true)
      }
      if (canDeploy) {
        const fingerprint = JSON.stringify(desired)
        if (savedRevision.current?.fingerprint !== fingerprint) {
          const revision = await api<{ id: string }>(
            `/projects/${project}/services/${slug}/configuration`,
            'PUT',
            { config: desired, previous: savedRevision.current?.id },
          )
          savedRevision.current = { fingerprint, id: revision.id }
          requestKey.current = crypto.randomUUID()
        }
        if (wantsDeploy) {
          const fingerprint = savedRevision.current!.id
          if (deploymentFingerprint.current !== fingerprint) {
            deploymentFingerprint.current = fingerprint
            requestKey.current = crypto.randomUUID()
          }
          await api(`/projects/${project}/services/${slug}/deploy`, 'POST', {
            revision: savedRevision.current!.id,
            request_key: requestKey.current,
          })
        }
      }
      await navigate({
        to: '/projects/$projectSlug/applications/$appSlug',
        params: { projectSlug: project, appSlug: slug },
      })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to create service')
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }
  return (
    <>
      <section className="admin-content min-w-0 flex flex-col gap-7">
        <Button asChild className="px-0" variant="ghost">
          <Link
            to="/projects/$projectSlug/services"
            params={{ projectSlug: project }}
          >
            <ArrowLeft data-icon="inline-start" />
            Services
          </Link>
        </Button>
        <div>
          <p className="eyebrow">NEW SERVICE</p>
          <h1 className="mt-2 text-2xl font-semibold">
            {selected
              ? 'Set up your service'
              : 'What would you like to deploy?'}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {selected
              ? 'Start with the essentials. Fine-tune the rest when you need it.'
              : 'Choose a source to get started.'}
          </p>
        </div>
        {!canCreate ? (
          <Alert>
            <AlertDescription>
              You need permission to create services in this project.
            </AlertDescription>
          </Alert>
        ) : !selected ? (
          <div className="grid gap-6 md:grid-cols-2">
            {['From your code', 'From Docker'].map((group) => (
              <section key={group} className="min-w-0 flex flex-col gap-3">
                <h2 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  {group}
                </h2>
                {sources
                  .filter((s) => s.group === group)
                  .map((item) => (
                    <Button
                      key={item.key}
                      aria-label={item.title}
                      data-source-choice={item.key}
                      onClick={() => choose(item.key)}
                      className="group h-auto min-h-36 w-full text-left"
                      variant="choice"
                    >
                      <span className="flex w-full items-start gap-4">
                        <span className="rounded-lg border border-border bg-background p-3">
                          <item.icon
                            size={25}
                            strokeWidth={1.5}
                            aria-hidden="true"
                          />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-base font-semibold">
                            {item.title}
                          </span>
                          <span className="mt-2 block text-sm leading-relaxed text-muted-foreground">
                            {item.description}
                          </span>
                        </span>
                        <ArrowRight
                          data-icon="inline-start"

                          className="mt-3 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-1"
                          aria-hidden="true"
                        />
                      </span>
                    </Button>
                  ))}
              </section>
            ))}
          </div>
        ) : (
          <Form onSubmit={submit} noValidate className="flex flex-col gap-6">
            <FieldSet disabled={busy} className="min-w-0 flex flex-col gap-6">
              <Card
                size="compact"
                className="flex flex-wrap items-center gap-3"
              >
                <source.icon size={21} aria-hidden="true" />
                <span className="min-w-0 flex-1 font-medium">
                  {source.title}
                </span>
                <QuickTip
                  content={sourceHelp[selected]}
                  side="bottom"
                  className="max-w-72"
                  portal
                >
                  <Button
                    type="button"
                    aria-label={`About ${source.title}`}
                    size="icon"
                    variant="ghost"
                  >
                    <Info aria-hidden="true" />
                  </Button>
                </QuickTip>
                <Button type="button" disabled={created} onClick={change}>
                  Change
                </Button>
              </Card>
              {!canDeploy && (
                <p className="text-sm text-muted-foreground">
                  Create the service now. Deployment permission is needed to
                  configure and deploy it.
                </p>
              )}
              <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_17rem]">
                <div className="min-w-0 flex flex-col gap-4">
                  <Card className="flex flex-col gap-5">
                    <Field data-disabled={created}>
                      <FieldLabel>Service name</FieldLabel>
                      <Input
                        ref={nameField}
                        required
                        maxLength={100}
                        disabled={created}
                        placeholder="My application"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                      />
                    </Field>
                    {canDeploy && setupLater(selected) ? (
                      <p className="text-sm text-muted-foreground">
                        {selected === 'git'
                          ? 'Next you connect a GitHub App or an access token and pick the repository. Creating the service does not deploy it.'
                          : 'Next you upload your files and publish them. Creating the service does not deploy it.'}
                      </p>
                    ) : (
                      canDeploy && (
                        <SourceFields
                          config={config}
                          onChange={setConfig}
                          mode="create"
                        />
                      )
                    )}
                  </Card>
                  {canDeploy && !setupLater(selected) && (
                    <section
                      className="flex flex-col gap-3"
                      aria-label="Deployment host"
                    >
                      <div className="flex items-center justify-between">
                        <h2 className="text-sm font-medium">Deployment host</h2>
                        <span className="text-xs text-muted-foreground">
                          {eligible.length} available
                        </span>
                      </div>
                      <ErrorMessage message={hostError} />
                      {!hosts && !hostError && (
                        <p
                          role="status"
                          className="text-sm text-muted-foreground"
                        >
                          Loading hosts…
                        </p>
                      )}
                      {hosts?.length === 0 && (
                        <Card
                          size="compact"
                          className="text-sm text-muted-foreground"
                        >
                          No hosts connected. Add a connector to deploy
                          services.
                        </Card>
                      )}
                      <ToggleGroup
                        type="single"
                        value={config.connector_id}
                        spacing={3}
                        className="grid w-full gap-3 sm:grid-cols-2"
                        aria-label="Deployment host"
                        onValueChange={(connector_id) => {
                          if (connector_id)
                            setConfig({ ...config, connector_id })
                        }}
                      >
                        {hosts?.map((host) => {
                          const issue = hostIssue(host),
                            active = config.connector_id === host.id
                          return (
                            <ToggleGroupItem
                              key={host.id}
                              value={host.id}
                              aria-label={`Deploy to ${host.name}`}
                              aria-describedby={`host-state-${host.id}`}
                              disabled={!!issue}
                              variant="choice"
                              className="h-auto w-full justify-start p-4 text-left"
                            >
                              <Server
                                data-icon="inline-start"

                                className="shrink-0"
                                aria-hidden="true"
                              />
                              <span className="min-w-0 flex-1">
                                <span className="block break-all text-sm font-medium">
                                  {host.name}
                                </span>
                                <span
                                  id={`host-state-${host.id}`}
                                  className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground"
                                >
                                  <span
                                    className={cn(
                                      'size-1.5 rounded-full',
                                      issue
                                        ? 'bg-muted-foreground'
                                        : 'bg-status-success',
                                    )}
                                    aria-hidden="true"
                                  />
                                  {issue ?? 'Connected'}
                                </span>
                              </span>
                              {active && !issue && (
                                <Check
                                  data-icon="inline-start"

                                  className="shrink-0"
                                  aria-hidden="true"
                                />
                              )}
                            </ToggleGroupItem>
                          )
                        })}
                      </ToggleGroup>
                    </section>
                  )}
                  <CollapsibleSection
                    title="Advanced settings"
                    count={customSlug !== undefined ? 1 : 0}
                  >
                    <Field data-disabled={created}>
                      <FieldLabel>Slug</FieldLabel>
                      <Input
                        name="slug"
                        required
                        pattern="[a-z0-9]+(-[a-z0-9]+)*"
                        maxLength={100}
                        disabled={created}
                        value={slug}
                        onChange={(e) =>
                          setCustomSlug(e.target.value || undefined)
                        }
                      />
                    </Field>
                  </CollapsibleSection>
                  {canDeploy && !compose && !setupLater(selected) && (
                    <RuntimeFields
                      allowPlaintext
                      value={config.runtime}
                      onChange={(runtime) => setConfig({ ...config, runtime })}
                      compact
                    />
                  )}
                </div>
                <aside className="hidden min-w-0 flex flex-col gap-4 xl:sticky xl:top-6 xl:block">
                  <Card className="flex flex-col gap-4">
                    <CardHeader>
                      <CardTitle asChild>
                        <h2 className="text-sm font-semibold">Your service</h2>
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      <dl className="flex flex-col gap-4 text-sm">
                        <div>
                          <dt className="text-xs text-muted-foreground">
                            Name
                          </dt>
                          <dd className="mt-1 break-all">
                            {name || 'Untitled service'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">
                            Source
                          </dt>
                          <dd className="mt-1">{source.title}</dd>
                        </div>
                        {canDeploy && (
                          <div>
                            <dt className="text-xs text-muted-foreground">
                              Host
                            </dt>
                            <dd className="mt-1 break-all">
                              {hosts?.find((h) => h.id === config.connector_id)
                                ?.name ?? 'Not selected'}
                            </dd>
                          </div>
                        )}
                      </dl>
                    </CardContent>
                  </Card>
                </aside>
              </div>
              <ErrorMessage message={error || fieldError} />
              {created && error && (
                <Button asChild>
                  <Link
                    to="/projects/$projectSlug/applications/$appSlug"
                    params={{ projectSlug: project, appSlug: slug }}
                  >
                    Open created service
                    <ArrowRight data-icon="inline-start" />
                  </Link>
                </Button>
              )}
              {canDeploy && !setupLater(selected) && (
                <DeploymentPolicyFields
                  value={config.deployment}
                  onChange={(deployment) =>
                    setConfig({ ...config, deployment })
                  }
                />
              )}
              {canDeploy && selected === 'compose' && (
                <Card className="flex flex-col gap-3">
                  <CardHeader>
                    <CardTitle asChild>
                      <h2 className="font-semibold">
                        Compose runtime variables
                      </h2>
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <EnvironmentEditor
                      allowPlaintext
                      value={config.runtime.environment}
                      onChange={(environment) =>
                        setConfig({
                          ...config,
                          runtime: { ...config.runtime, environment },
                        })
                      }
                    />
                  </CardContent>
                </Card>
              )}
              {canDeploy && selected === 'compose' && config.deployment && (
                <ComposeWatchFields
                  value={config.deployment}
                  onChange={(deployment) =>
                    setConfig({ ...config, deployment })
                  }
                />
              )}
              <div className="flex flex-wrap items-center justify-between gap-3 bg-background py-4">
                <Separator className="basis-full" />
                <span className="text-xs text-muted-foreground">
                  Saving a draft does not deploy.
                </span>
                <div className="flex flex-wrap gap-2">
                  <Button variant="primary" type="submit" disabled={busy}>
                    {busy
                      ? 'Saving…'
                      : canDeploy
                        ? setupLater(selected)
                          ? selected === 'git'
                            ? 'Continue to repository setup'
                            : 'Continue to upload'
                          : 'Save draft'
                        : 'Create service'}
                  </Button>
                  {canDeploy && !setupLater(selected) && (
                    <Button type="submit" data-deploy="true" disabled={busy}>
                      Create and deploy
                      <ArrowRight data-icon="inline-start" />
                    </Button>
                  )}
                </div>
              </div>
            </FieldSet>
          </Form>
        )}
      </section>
    </>
  )
}
