import { SearchSelect } from '../components/ui/search-select'
import { useNavigate } from '@tanstack/react-router'
import { s3App, s3Ports } from '@kloud/protocol/buckets'
import {
  ArrowRightToLine,
  Box,
  Database,
  GitBranch,
  HardDrive,
  Layers,
  Network,
  Rocket,
  Upload,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  dockerfileArguments,
  dockerfileFrameworks,
  type DockerfileFramework,
} from '@kloud/protocol/dockerfiles'
import { siteLimits, type DeploymentConfig } from '@kloud/protocol'
import {
  platformConfigSchema,
  type PlatformConfig,
} from '@kloud/protocol/platform'
import {
  databaseEngineNames,
  offeredVersions,
  databaseEngines,
  type DatabaseEngine,
} from '@kloud/protocol/databases'
import { api, hasServer } from '../api'
import { matchingZone } from '../cloudflare-links'
import { bytes, ErrorMessage, useLive } from '../components'
import { Choice, Choices } from '../components/choice'
import { LinesInput } from '../components/lines-input'
import { SettingRow } from '../components/setting-row'
import { StateMark } from '../components/state-mark'
import { Card } from '../components/ui/card'
import { Button, Input, Textarea } from '../components/ui/controls'
import { CollapsibleSection } from '../components/ui/collapsible'
import { Field, FieldDescription, FieldLabel } from '../components/ui/field'
import { Form } from '../components/ui/form'
import { EnvironmentEditor, type VariableTypes } from '../environment-editor'
import { organizationSlug } from '../organization-switcher'
import { Page, Section } from '../page'
import {
  matches,
  RepositoryDeploymentOptions,
  applyOption,
  type DeploymentOption,
} from '../repository-deployment-options'
import { effectiveAddresses } from '../server-addresses'
import { newConfig, type Host } from '../service-configuration'
import { readFolder, readZip, type SiteEntry } from '../site-upload'
import { useAction } from '../use-action'
import { GenerateName, useWildcards, wildcardOf } from '../wildcard-names'
import { ownSpace, useWorkspace } from '../workspace'
import {
  RepositoryLink,
  MissingDockerfile,
  sourceOf,
  useLinkCheck,
  type Place,
} from './git-source'
import { NewProjectButton } from './project-dialog'

type Kind = 'git' | 'compose' | 'site' | 'image' | 'database' | 's3'
const kinds: { id: Kind; label: string; detail: string; icon: LucideIcon }[] = [
  {
    id: 'git',
    label: 'Git repository',
    detail: 'GitHub, Forgejo or any Git server',
    icon: GitBranch,
  },
  {
    id: 'compose',
    label: 'Compose file',
    detail: 'Paste it or choose the file',
    icon: Layers,
  },
  {
    id: 'image',
    label: 'Docker image',
    detail: 'From any registry',
    icon: Box,
  },
  {
    id: 'site',
    label: 'Upload a site',
    detail: 'A folder or ZIP of HTML',
    icon: Upload,
  },
  {
    id: 'database',
    label: 'Database',
    detail: `PostgreSQL, MySQL, Valkey and ${databaseEngineNames.length - 3} more`,
    icon: Database,
  },
  {
    id: 's3',
    label: 'S3 storage',
    detail: 'For files, with its own keys',
    icon: HardDrive,
  },
]
/** Nothing new runs for these, they only get a way in. */
const outside = [
  {
    kind: 'proxy',
    label: 'Proxy an app',
    detail: 'Already running somewhere else',
    icon: ArrowRightToLine,
  },
  {
    kind: 'forward',
    label: 'Forward a port',
    detail: 'To a container on a server',
    icon: Network,
  },
]

export function NewAppPage({
  kind: wanted,
  project: startProject,
}: {
  kind?: string
  project?: string
}) {
  const { user, space } = useWorkspace()
  const navigate = useNavigate()
  const kind = kinds.find((item) => item.id === wanted)?.id ?? 'git'
  const tunnels = space === ownSpace && hasServer(user, 'connectors.manage')
  return (
    <Page
      title="New app"
      crumbs={[{ label: 'Apps', to: '/apps' }]}
      lead="Choose what to run. Nothing starts until you press Deploy."
    >
      <div className="@container">
        <div className="grid items-start gap-x-9 gap-y-7 @3xl:grid-cols-[minmax(0,1fr)_280px] @3xl:grid-rows-[auto_1fr]">
          <Section title="What to add">
            <Choices label="What to add" className="sm:grid-cols-2">
              {kinds.map((item) => (
                <Choice
                  key={item.id}
                  icon={item.icon}
                  title={item.label}
                  detail={item.detail}
                  chosen={item.id === kind}
                  onChoose={() =>
                    void navigate({
                      to: '/apps/new',
                      search: { kind: item.id, project: startProject },
                    })
                  }
                />
              ))}
              {tunnels &&
                outside.map((item) => (
                  <Choice
                    key={item.kind}
                    icon={item.icon}
                    title={item.label}
                    detail={item.detail}
                    chosen={false}
                    onChoose={() =>
                      void navigate({
                        to: '/public-access',
                        search: { kind: item.kind },
                      })
                    }
                  />
                ))}
            </Choices>
          </Section>
          <NewForm
            // Another kind or space starts over, a created app stays behind it.
            key={`${kind}/${space}`}
            kind={kind}
            startProject={startProject}
          />
        </div>
      </div>
    </Page>
  )
}

const engineNotes: Record<DatabaseEngine, string> = {
  postgres: 'A good choice for most apps.',
  mysql: 'For apps that ask for MySQL. Needs about 450 MB of memory.',
  mariadb: 'Works with most apps made for MySQL, and needs less memory.',
  mongodb: 'Stores documents instead of tables.',
  clickhouse:
    'For statistics over very many rows. Needs about 400 MB of memory even when idle.',
  libsql:
    'SQLite as a server, for apps that use Turso or libSQL. Small, and needs very little memory.',
  redis: 'A fast store for caches, queues and sessions.',
  valkey: 'The open source successor of Redis, used the same way.',
  keydb:
    'A variant of Redis that uses several processor cores. Its last release is from 2023, so Valkey is the safer choice for something new.',
}
interface Server extends Host {
  away?: boolean
}
const titles: Record<Kind, string> = {
  git: 'Repository',
  compose: 'Compose file',
  site: 'Site',
  image: 'Image',
  database: 'Database',
  s3: 'S3 storage',
}
/** A name for the app, from what the person already entered. */
function suggestName(kind: Kind, source: string) {
  const last =
    source
      .trim()
      .replace(/[?#].*$/, '')
      .replace(/\/+$/, '')
      .replace(/\.git$/, '')
      .split('/') ?? []
  if (kind === 'git') {
    const at = last.findIndex((part) => part.includes('.') || part === '')
    const parts = last.slice(last[0]?.startsWith('http') ? 3 : at + 1)
    return parts[1] ?? ''
  }
  return kind === 'image' ? (last.at(-1)?.split(/[:@]/)[0] ?? '') : ''
}

/** Letters and digits only, so that it fits in every address. */
function randomText(length: number) {
  const letters =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  let text = ''
  while (text.length < length)
    for (const byte of crypto.getRandomValues(new Uint8Array(length)))
      if (byte < 248 && text.length < length) text += letters[byte % 62]
  return text
}

function NewForm({
  kind,
  startProject,
}: {
  kind: Kind
  startProject?: string
}) {
  const { space, list, projects, refresh } = useWorkspace()
  const navigate = useNavigate()
  const own = space === ownSpace
  const targets = projects.filter((item) => !item.standalone && item.can_create)
  const alone = !own || !!list?.can_create_project
  const [project, setProject] = useState(startProject ?? ''),
    [name, setName] = useState(''),
    [server, setServer] = useState(''),
    [address, setAddress] = useState(''),
    [port, setPort] = useState(''),
    [link, setLink] = useState(''),
    [image, setImage] = useState(''),
    [compose, setCompose] = useState(''),
    [engine, setEngine] = useState<DatabaseEngine>('postgres'),
    [version, setVersion] = useState(''),
    [picked, setPicked] = useState<SiteEntry[]>([]),
    [spa, setSpa] = useState(false),
    [environment, setEnvironment] = useState<Record<string, string>>({}),
    [variableTypes, setVariableTypes] = useState<VariableTypes>({}),
    [memory, setMemory] = useState(''),
    [registry, setRegistry] = useState({
      server: '',
      username: '',
      password: '',
    }),
    [progress, setProgress] = useState(''),
    [made, setMade] = useState<Place>()
  const revision = useRef<string>(undefined)
  const request = useRef(crypto.randomUUID())
  // The password and volume of S3 storage, the same when it is tried again.
  const kept = useRef<string[]>(undefined)
  const { busy, error, setError, run } = useAction(refresh)
  // Without the right to add standalone apps, a project has to be chosen.
  const target =
    targets.find((item) => item.slug === project)?.slug ??
    (alone ? '' : (targets[0]?.slug ?? ''))
  const { data: hosts, error: hostsError } = useLive<Server[]>(
    target
      ? `/projects/${target}/hosts`
      : alone && list
        ? `/apps/hosts${own ? '' : `?space=${space}`}`
        : null,
  )
  const wildcards = useWildcards(
    target ? `project=${target}` : own ? '' : `space=${space}`,
  )
  const shared = wildcardOf(wildcards, address.trim().toLowerCase())
  const needed =
    kind === 's3'
      ? 's3-v1'
      : kind !== 'database'
        ? 'deploy'
        : engine === 'postgres'
          ? 'database-versions-v1'
          : engine === 'libsql'
            ? 'libsql-v1'
            : 'databases-v1'
  const usable = hosts?.filter((host) => host.capabilities.includes(needed))
  const host =
    usable?.find((item) => item.id === server) ??
    usable?.find((item) => !item.away) ??
    usable?.[0]
  const where = {
    made,
    project: target || undefined,
    space: own ? undefined : space,
  }
  const check = useLinkCheck(kind === 'git' ? link : '', where)
  const found =
    check.answer && check.answer.access !== 'none' ? check.answer : undefined
  const [source, setSource] =
    useState<Extract<PlatformConfig['source'], { type: 'github' }>['config']>()
  const options = found?.inspection.options ?? []
  useEffect(() => {
    setSource(found && sourceOf(found, found.inspection.options?.[0]))
    const listens = found?.inspection.options?.[0]?.port
    if (listens) setPort((old) => old || String(listens))
  }, [found])
  const named = name || suggestName(kind, kind === 'image' ? image : link) || ''
  const stack =
    kind === 'compose' || (kind === 'git' && source?.kind === 'compose')
  const files = kind === 'site' || source?.kind === 'static'
  const canAddress = kind !== 'database' && !stack
  const empty =
    kind === 'git' && found && !options.length && !source?.dockerfile

  async function create(): Promise<Place> {
    if (made) return made
    const title = named.trim()
    const slug = organizationSlug(title)
    if (!slug) throw new Error('Give it a name first.')
    const type = stack ? 'compose' : 'application'
    let place: Place
    if (target) {
      await api(`/projects/${target}/services`, 'POST', {
        slug,
        name: title,
        description: '',
        type,
      })
      place = { project: target, slug }
    } else
      place = await api<Place>('/apps', 'POST', {
        slug,
        name: title,
        type,
        ...(own ? {} : { space }),
      })
    setMade(place)
    refresh()
    return place
  }
  const storage = (connector: string, slug: string) => {
    kept.current ??= [randomText(32), randomText(6).toLowerCase()]
    const [password, suffix] = kept.current
    const friend = target
      ? targets.find((item) => item.slug === target)?.space
      : !own
    return s3App(connector, slug, password!, suffix!, !!friend)
  }
  async function cancel() {
    // Nothing was deployed, so the app only existed to hold its connection.
    if (made && !revision.current)
      await run('cancel', () =>
        api(`/projects/${made.project}/services/${made.slug}`, 'DELETE'),
      )
    await navigate({ to: '/apps' })
  }
  async function upload(base: string) {
    if (!picked.some((entry) => entry.path === 'index.html'))
      throw new Error('The site needs an index.html at its top level.')
    const large = picked.find(
      (entry) => entry.content.size > siteLimits.fileBytes,
    )
    if (large)
      throw new Error(
        `${large.path} is larger than ${bytes(siteLimits.fileBytes)}.`,
      )
    let next = 0,
      done = 0
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (next < picked.length) {
          const entry = picked[next++]!
          await api(
            `${base}/files/content?path=${encodeURIComponent(entry.path)}`,
            'PUT',
            entry.content,
          )
          setProgress(`Uploading ${++done} of ${picked.length}`)
        }
      }),
    )
    return (await api<{ id: string }>(`${base}/files/release`, 'POST', {})).id
  }
  async function openAddress(base: string, place: Place, hostname: string) {
    const path = `${base}/domains`
    const existing =
      await api<{ id: string; config: { hostname: string } }[]>(path)
    if (!existing.some((item) => item.config.hostname === hostname))
      await api(path, 'POST', {
        connector_id: shared?.connector_id ?? host!.id,
        ...(shared && shared.connector_id !== host!.id
          ? { target_connector: host!.id }
          : {}),
        config: {
          hostname,
          path: '/',
          port: files ? 80 : kind === 's3' ? s3Ports.files : Number(port),
          container: `kloud-${place.project}-${place.slug}`,
          // Nobody gives out certificates for names of this computer.
          https: !hostname.endsWith('.localhost'),
          redirect: !hostname.endsWith('.localhost'),
        },
      })
    if (shared) return
    // Without a connected Cloudflare domain, the record is made by hand.
    const ipv4 = effectiveAddresses(host).ipv4
    if (!ipv4) return
    try {
      const { zones } = await api<{ zones: { id: string; name: string }[] }>(
        `/projects/${place.project}/dns`,
      )
      const zone = matchingZone(zones, hostname)
      const row = (
        await api<{ id: string; config: { hostname: string } }[]>(path)
      ).find((item) => item.config.hostname === hostname)
      if (zone && row)
        await api(`${path}/${row.id}/dns`, 'POST', {
          zone: zone.id,
          type: 'A',
          address: ipv4,
        })
    } catch {
      /* The Domains tab shows the missing record and how to add it. */
    }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const later =
      (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') ===
      'later'
    const hostname = canAddress ? address.trim().toLowerCase() : ''
    await run(later ? 'later' : 'create', async () => {
      if (!host) throw new Error('Choose a server.')
      if (kind === 'database') {
        const slug = organizationSlug(named)
        if (!slug) throw new Error('Give it a name first.')
        const body = {
          slug,
          name: named.trim(),
          engine,
          version: version || undefined,
          connector_id: host.id,
          request_key: request.current,
        }
        const result = target
          ? await api<{ resource: string }>(
              `/projects/${target}/databases`,
              'POST',
              body,
            )
          : await api<{ project: string; database: string }>('/apps', 'POST', {
              ...body,
              type: 'database',
              ...(own ? {} : { space }),
            })
        await navigate({
          to: '/projects/$projectSlug/databases/$databaseId',
          params: {
            projectSlug: 'project' in result ? result.project : target,
            databaseId:
              'database' in result ? result.database : result.resource,
          },
        })
        return
      }
      if (kind === 'git' && !source)
        throw new Error(
          check.checking
            ? 'Kloud is still checking the repository.'
            : 'Choose how Kloud opens your repository, and which one it is.',
        )
      if (empty)
        throw new Error('Choose a Dockerfile for this repository first.')
      if (kind === 'site' && !picked.length)
        throw new Error('Choose the folder or ZIP file of your site.')
      const place = await create()
      const base = `/projects/${place.project}/services/${place.slug}`
      const config: PlatformConfig =
        kind === 's3'
          ? storage(host.id, place.slug)
          : {
              ...newConfig(),
              connector_id: host.id,
              source:
                kind === 'git'
                  ? {
                      type: 'github',
                      config: { ...source!, connector_id: host.id },
                    }
                  : kind === 'compose'
                    ? { type: 'compose', content: compose }
                    : kind === 'site'
                      ? { type: 'static', release: await upload(base), spa }
                      : {
                          type: 'image',
                          image: image.trim(),
                          ...(registry.server ? { registry } : {}),
                        },
            }
      config.runtime = {
        ...config.runtime,
        environment: { ...config.runtime.environment, ...environment },
        ...(memory && !stack ? { memoryMb: Number(memory) } : {}),
      }
      if (kind === 'git') config.variable_types = variableTypes
      const parsed = platformConfigSchema.safeParse(config)
      if (!parsed.success)
        throw new Error(
          parsed.error.issues.map((issue) => issue.message).join(' '),
        )
      setProgress('Saving')
      revision.current = (
        await api<{ id: string }>(`${base}/configuration`, 'PUT', {
          config: parsed.data,
          previous: revision.current,
        })
      ).id
      if (hostname) await openAddress(base, place, hostname)
      if (!later)
        await api(`${base}/deploy`, 'POST', {
          revision: revision.current,
          request_key: request.current,
        })
      await navigate({
        to: '/projects/$projectSlug/applications/$appSlug',
        params: { projectSlug: place.project, appSlug: place.slug },
      })
    })
    setProgress('')
  }
  const ipv4 = effectiveAddresses(host).ipv4
  const chosen = source && options.find((item) => matches(source, item))
  const asked = source?.dockerfile
    ? dockerfileArguments(source.dockerfile)
    : chosen?.arguments
  const empties = (asked ?? []).filter((key) => !environment[key])
  const portField = (
    <Field>
      <FieldLabel>Port the app listens on</FieldLabel>
      <Input
        type="number"
        required={!!address}
        min={1}
        max={65535}
        placeholder="3000"
        className="font-mono"
        value={port}
        onChange={(event) => setPort(event.target.value)}
      />
    </Field>
  )
  const blocked = !!busy || !host || (kind === 'git' && check.checking)
  const deploys = kind !== 'database'
  return (
    <Form
      onSubmit={(event) => void submit(event)}
      // Both parts are placed by the grid of the page.
      style={{ display: 'contents' }}
      className="contents"
    >
      <div className="flex min-w-0 flex-col gap-7">
        <Section title={titles[kind]}>
          <Card className="gap-5 p-5">
            {kind === 'git' && (
              <>
                <RepositoryLink
                  link={link}
                  onLink={setLink}
                  check={check}
                  where={where}
                  prepare={create}
                  quiet
                  branch={
                    found &&
                    source && (
                      <Field>
                        <FieldLabel>Branch</FieldLabel>
                        <SearchSelect
                          value={source.branch}
                          onChange={(event) =>
                            setSource({ ...source, branch: event.target.value })
                          }
                        >
                          {[...new Set([source.branch, ...found.branches])].map(
                            (branch) => (
                              <option key={branch}>{branch}</option>
                            ),
                          )}
                        </SearchSelect>
                      </Field>
                    )
                  }
                />
                {found && source && (
                  <div className="flex flex-col gap-5 border-t border-border pt-5">
                    {!!options.length && (
                      <Detected
                        option={options.length === 1 ? options[0]! : chosen}
                        framework={
                          options.length === 1
                            ? found.inspection.framework
                            : null
                        }
                        count={options.length}
                      />
                    )}
                    {options.length > 1 && (
                      <RepositoryDeploymentOptions
                        value={source}
                        options={options}
                        onChange={(next) => {
                          setSource(next)
                          const listens = options.find((item) =>
                            matches(next, item),
                          )?.port
                          if (listens) setPort(String(listens))
                        }}
                      />
                    )}
                    {!options.length && (
                      <MissingDockerfile
                        found={found}
                        value={source.dockerfile}
                        onRecheck={check.again}
                        onChange={(dockerfile, expected) => {
                          setSource({
                            ...applyOption(source, {
                              kind: 'dockerfile',
                              build_file: 'Dockerfile',
                              context: '.',
                              app_root: '.',
                              reason: '',
                            }),
                            dockerfile,
                          })
                          if (expected) setPort(String(expected))
                        }}
                      />
                    )}
                    {source.kind !== 'static' && (
                      <div className="grid gap-4 sm:grid-cols-[repeat(auto-fit,minmax(150px,1fr))]">
                        {!!options.length && (
                          <>
                            <Field>
                              <FieldLabel>
                                {source.kind === 'compose'
                                  ? 'Compose file'
                                  : 'Dockerfile'}
                              </FieldLabel>
                              <Input
                                required
                                autoComplete="off"
                                spellCheck={false}
                                className="font-mono"
                                value={source.build_file}
                                onChange={(event) =>
                                  setSource({
                                    ...source,
                                    build_file: event.target.value,
                                  })
                                }
                              />
                            </Field>
                            <Field>
                              <FieldLabel>Folder to build in</FieldLabel>
                              <Input
                                required
                                autoComplete="off"
                                spellCheck={false}
                                className="font-mono"
                                value={source.context}
                                onChange={(event) =>
                                  setSource({
                                    ...source,
                                    context: event.target.value,
                                  })
                                }
                              />
                            </Field>
                          </>
                        )}
                        {!stack &&
                          (!!options.length || source.dockerfile) &&
                          portField}
                      </div>
                    )}
                    <Pushes
                      value={source}
                      possible={found.auto_deploy}
                      open={found.access === 'public'}
                      onChange={setSource}
                    />
                  </div>
                )}
              </>
            )}
            {kind === 'image' && (
              <>
                <Field>
                  <FieldLabel>Image</FieldLabel>
                  <Input
                    required
                    autoFocus
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="ghcr.io/you/your-app:latest"
                    value={image}
                    onChange={(event) => setImage(event.target.value)}
                  />
                </Field>
                <CollapsibleSection title="Private registry">
                  <div className="grid gap-4 sm:grid-cols-3">
                    {(['server', 'username', 'password'] as const).map(
                      (field) => (
                        <Field key={field}>
                          <FieldLabel>
                            {field === 'server'
                              ? 'Private registry'
                              : field === 'username'
                                ? 'Username'
                                : 'Password'}
                          </FieldLabel>
                          <Input
                            type={field === 'password' ? 'password' : 'text'}
                            autoComplete={
                              field === 'password' ? 'new-password' : 'off'
                            }
                            placeholder={
                              field === 'server' ? 'ghcr.io' : undefined
                            }
                            value={registry[field]}
                            onChange={(event) =>
                              setRegistry({
                                ...registry,
                                [field]: event.target.value,
                              })
                            }
                          />
                        </Field>
                      ),
                    )}
                  </div>
                </CollapsibleSection>
              </>
            )}
            {kind === 'compose' && (
              <>
                <Field>
                  <FieldLabel>Compose file</FieldLabel>
                  <Textarea
                    required
                    rows={12}
                    spellCheck={false}
                    className="font-mono text-[13px]"
                    placeholder={'services:\n  web:\n    image: nginx:alpine'}
                    value={compose}
                    onChange={(event) => setCompose(event.target.value)}
                  />
                </Field>
                <Field>
                  <FieldLabel>Or choose the file</FieldLabel>
                  <Input
                    type="file"
                    accept=".yml,.yaml"
                    onChange={(event) => {
                      const file = event.target.files?.[0]
                      if (file) void file.text().then(setCompose)
                    }}
                  />
                </Field>
              </>
            )}
            {kind === 'site' && (
              <>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel>Folder</FieldLabel>
                    <Input
                      type="file"
                      {...{ webkitdirectory: '' }}
                      onChange={(event) =>
                        void readFolder([...(event.target.files ?? [])])
                          .then(setPicked)
                          .catch((e) => setError(e.message))
                      }
                    />
                  </Field>
                  <Field>
                    <FieldLabel>Or a ZIP file</FieldLabel>
                    <Input
                      type="file"
                      accept=".zip"
                      onChange={(event) => {
                        const file = event.target.files?.[0]
                        if (file)
                          void readZip(file, siteLimits.totalBytes)
                            .then(setPicked)
                            .catch((e) => setError(e.message))
                      }}
                    />
                  </Field>
                </div>
                <p role="status" className="text-[13px] text-muted-foreground">
                  {picked.length
                    ? `${picked.length} files, ${bytes(picked.reduce((sum, entry) => sum + entry.content.size, 0))}`
                    : 'It needs an index.html at the top level.'}
                </p>
                <SettingRow
                  title="Single-page app"
                  detail="Unknown addresses open index.html"
                  checked={spa}
                  onChange={setSpa}
                />
              </>
            )}
            {kind === 's3' && (
              <p className="max-w-[72ch] text-[13px] text-muted-foreground">
                For programs that speak S3, the way Amazon stores files. It runs{' '}
                <a
                  href="https://silo.pgsty.com"
                  target="_blank"
                  rel="noreferrer"
                  className="text-primary hover:underline"
                >
                  Silo
                </a>
                , a community version of MinIO, with its own random password.
                The files stay on the server you choose, and Kloud does not back
                them up.
              </p>
            )}
            {kind === 'database' && (
              <Field>
                <FieldLabel>Type</FieldLabel>
                <SearchSelect
                  value={engine}
                  onChange={(event) => {
                    setEngine(event.target.value as DatabaseEngine)
                    setVersion('')
                  }}
                >
                  {databaseEngineNames.map((id) => (
                    <option key={id} value={id}>
                      {databaseEngines[id].label}
                    </option>
                  ))}
                </SearchSelect>
                <FieldDescription>
                  {engineNotes[engine]} It gets{' '}
                  {engine === 'libsql'
                    ? 'its own address and token.'
                    : 'its own username and a random password.'}
                </FieldDescription>
              </Field>
            )}
            {kind === 'database' && offeredVersions(engine).length > 1 && (
              <Field className="max-w-sm">
                <FieldLabel>Version</FieldLabel>
                <SearchSelect
                  value={version || offeredVersions(engine)[0]}
                  onChange={(event) => setVersion(event.target.value)}
                >
                  {offeredVersions(engine).map((item, index) => (
                    <option key={item} value={item}>
                      {`${item}${index ? '' : ' (recommended)'}`}
                    </option>
                  ))}
                </SearchSelect>
                <FieldDescription>
                  To change to another main version later, restore a backup into
                  a new database.
                </FieldDescription>
              </Field>
            )}
          </Card>
        </Section>
        {(kind === 'image' ||
          kind === 'compose' ||
          (kind === 'git' && !!source)) && (
          <Section
            title="Variables"
            description={
              asked?.length
                ? 'The Dockerfile names some of them itself. Add any others your app needs.'
                : 'Settings and secrets that your app reads, as a list or a whole .env file.'
            }
          >
            <EnvironmentEditor
              value={environment}
              types={variableTypes}
              builds={kind === 'git' ? source?.kind : undefined}
              asked={asked}
              onChange={(values, types) => {
                setEnvironment(values)
                setVariableTypes(types)
              }}
              allowPlaintext
            />
          </Section>
        )}
        {deploys && !stack && (
          <CollapsibleSection title="More options">
            <Field className="max-w-sm">
              <FieldLabel>Memory limit in MB</FieldLabel>
              <Input
                type="number"
                min={16}
                placeholder="No limit"
                value={memory}
                onChange={(event) => setMemory(event.target.value)}
              />
            </Field>
          </CollapsibleSection>
        )}
      </div>
      <div className="min-w-0 @3xl:sticky @3xl:top-6 @3xl:col-start-2 @3xl:row-span-2 @3xl:row-start-1">
        <Section title="Where it goes">
          <Card className="gap-5 p-5">
            <Field>
              <FieldLabel>Name</FieldLabel>
              <Input
                required
                maxLength={60}
                disabled={!!made}
                value={name || named}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel>Project</FieldLabel>
              <SearchSelect
                value={target}
                disabled={!!made}
                onChange={(event) => setProject(event.target.value)}
              >
                {alone && <option value="">None, on its own</option>}
                {targets.map((item) => (
                  <option key={item.slug} value={item.slug}>
                    {item.name}
                  </option>
                ))}
              </SearchSelect>
              {!made && (
                <div>
                  <NewProjectButton onMade={setProject}>
                    <Button
                      type="button"
                      variant="link"
                      className="h-auto min-h-0 self-start p-0 text-[13px]"
                    >
                      New project
                    </Button>
                  </NewProjectButton>
                </div>
              )}
            </Field>
            <Field>
              <FieldLabel>Server</FieldLabel>
              <SearchSelect
                value={host?.id ?? ''}
                onChange={(event) => setServer(event.target.value)}
              >
                {!host && <option value="">No server available</option>}
                {usable?.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                    {item.away ? ' (offline)' : ''}
                  </option>
                ))}
              </SearchSelect>
            </Field>
            {canAddress && (
              <Field>
                <FieldLabel>Address (optional)</FieldLabel>
                <Input
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={
                    kind === 's3' ? 's3.example.com' : 'app.example.com'
                  }
                  value={address}
                  onChange={(event) => setAddress(event.target.value)}
                />
                <FieldDescription>
                  {shared
                    ? `An unlisted name on ${shared.server}, which shares its certificate with others.`
                    : address
                      ? `HTTPS is set up for you. Kloud adds the DNS record if the domain is connected${ipv4 ? `, otherwise point it at ${ipv4}` : ''}.`
                      : kind === 's3'
                        ? 'To use it from the internet.'
                        : 'Leave it empty for bots and anything private.'}
                </FieldDescription>
                <GenerateName
                  wildcards={wildcards}
                  label="Generate one"
                  onName={setAddress}
                />
              </Field>
            )}
            {kind === 'image' && address && portField}
            {stack && (
              <p className="text-[13px] text-muted-foreground">
                You can give its services an address under Domains after the
                first deployment.
              </p>
            )}
            <div className="flex flex-col gap-2.5 border-t border-border pt-4">
              {!!empties.length && (
                <StateMark
                  state="stopped"
                  className="items-baseline whitespace-normal"
                  label={
                    empties.length === 1
                      ? `${empties[0]} still has no value`
                      : `${empties.length} names of the Dockerfile still have no value`
                  }
                />
              )}
              <ErrorMessage message={error || hostsError} />
              {usable && !usable.length && (
                <p role="status" className="text-[13px] text-muted-foreground">
                  {kind === 'database'
                    ? hosts?.some((item) =>
                        item.capabilities.includes('postgres'),
                      )
                      ? `Update the connector on your server to run ${databaseEngines[engine].label}.`
                      : 'No connected server can run databases yet.'
                    : kind === 's3' && hosts?.length
                      ? 'Update the connector on your server to run S3 storage.'
                      : 'No server is connected yet, and apps need one to run on.'}
                </p>
              )}
              {progress && (
                <span role="status" className="text-[13px] text-dim">
                  {progress}
                </span>
              )}
              <Button variant="primary" className="w-full" disabled={blocked}>
                {deploys && kind !== 's3' && <Rocket aria-hidden="true" />}
                {busy === 'create'
                  ? 'Working…'
                  : kind === 'database' || kind === 's3'
                    ? 'Create'
                    : 'Deploy'}
              </Button>
              {deploys && (
                <Button
                  variant="ghost"
                  className="w-full"
                  name="when"
                  value="later"
                  disabled={blocked}
                >
                  {busy === 'later' ? 'Saving…' : 'Save without deploying'}
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                className="w-full"
                disabled={!!busy}
                onClick={() => void cancel()}
              >
                Cancel
              </Button>
            </div>
          </Card>
        </Section>
      </div>
    </Form>
  )
}

/** What Kloud read in the repository, and how the app would run. */
function Detected({
  option,
  framework,
  count,
}: {
  option?: DeploymentOption
  framework?: DockerfileFramework | null
  count: number
}) {
  const title =
    count > 1
      ? `Kloud found ${count} ways to run this`
      : framework
        ? `Kloud found a ${framework === 'node' ? 'Node.js' : dockerfileFrameworks[framework].label} app`
        : option?.kind === 'compose'
          ? 'Kloud found a Compose file'
          : option?.kind === 'static'
            ? 'Kloud found a site'
            : 'Kloud found a Dockerfile'
  const asks = option?.arguments?.length
  const more = [
    option?.port && `listens on port ${option.port}`,
    asks && `asks for ${asks} build ${asks === 1 ? 'value' : 'values'}`,
  ].filter(Boolean)
  return (
    <div role="status">
      <StateMark
        state="done"
        label={title}
        className="text-sm font-semibold whitespace-normal"
      />
      {option && (
        <p className="ml-[18px] text-[13px] leading-normal break-words text-muted-foreground">
          {[
            count === 1 && option.reason,
            more.length && `It ${more.join(' and ')}.`,
          ]
            .filter(Boolean)
            .join(' ')}
        </p>
      )}
    </div>
  )
}

/** Whether a push deploys, and which files have to change for that. */
function Pushes({
  value,
  possible,
  open,
  onChange,
}: {
  value: DeploymentConfig
  possible: boolean
  /** Opened without a connection, so another way can still bring pushes. */
  open: boolean
  onChange: (value: DeploymentConfig) => void
}) {
  const [editing, setEditing] = useState(false)
  const paths = value.watch_paths ?? []
  return (
    <div className="flex flex-col gap-4">
      <SettingRow
        title={`Deploy when somebody pushes to ${value.branch}`}
        checked={possible && value.enabled}
        disabled={!possible}
        onChange={(enabled) => onChange({ ...value, enabled })}
        detail={
          !possible
            ? open
              ? 'Kloud does not hear about pushes to a public link. Use another way above to connect it.'
              : 'Kloud does not hear about pushes through this connection.'
            : !value.enabled
              ? 'You deploy it yourself.'
              : paths.length
                ? `Only if something changed in ${paths.length > 3 ? `${paths.slice(0, 2).join(', ')} and ${paths.length - 2} more` : paths.join(', ')}`
                : 'Every push deploys on its own.'
        }
      >
        {possible && value.enabled && (
          <Button
            type="button"
            aria-expanded={editing}
            onClick={() => setEditing(!editing)}
          >
            {editing ? 'Done' : 'Change paths'}
          </Button>
        )}
      </SettingRow>
      {possible && value.enabled && editing && (
        <Field>
          <FieldLabel>Only deploy a push when these files change</FieldLabel>
          <LinesInput
            autoFocus
            rows={3}
            className="font-mono text-xs"
            placeholder={'apps/web/**\npackages/**'}
            value={paths}
            onChange={(next) =>
              onChange({
                ...value,
                watch_paths: next.length ? next : undefined,
              })
            }
          />
          <FieldDescription>
            One folder, file or pattern per line, from the top of the
            repository. Start a line with ! to leave files out. Empty means
            every push.
          </FieldDescription>
        </Field>
      )}
    </div>
  )
}
