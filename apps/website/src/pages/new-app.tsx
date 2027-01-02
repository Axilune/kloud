import { SearchSelect } from '../components/ui/search-select'
import { Link, useNavigate } from '@tanstack/react-router'
import { s3App, s3Ports } from '@kloud/protocol/buckets'
import {
  ArrowRightToLine,
  Box,
  ChevronRight,
  Database,
  FileText,
  GitBranch,
  HardDrive,
  Upload,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { dockerfileArguments } from '@kloud/protocol/dockerfiles'
import { siteLimits } from '@kloud/protocol'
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
import { Button, Checkbox, Input, Textarea } from '../components/ui/controls'
import { CollapsibleSection } from '../components/ui/collapsible'
import { Field, FieldDescription, FieldLabel } from '../components/ui/field'
import { Form } from '../components/ui/form'
import { EnvironmentEditor, type VariableTypes } from '../environment-editor'
import { organizationSlug } from '../organization-switcher'
import { Page } from '../page'
import {
  matches,
  RepositoryDeploymentOptions,
  applyOption,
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
import { cn } from '@/lib/utils'

type Kind = 'git' | 'compose' | 'site' | 'image' | 'database' | 's3'
const groups: {
  title: string
  items: { id: Kind; label: string; detail: string; icon: LucideIcon }[]
}[] = [
  {
    title: 'From code',
    items: [
      {
        id: 'git',
        label: 'Git repository',
        detail: 'From GitHub, Forgejo or any Git server',
        icon: GitBranch,
      },
      {
        id: 'compose',
        label: 'Compose file',
        detail: 'Paste it or choose the file',
        icon: FileText,
      },
      {
        id: 'site',
        label: 'Upload a site',
        detail: 'A folder or ZIP with HTML',
        icon: Upload,
      },
    ],
  },
  {
    title: 'Ready to run',
    items: [
      {
        id: 'image',
        label: 'Docker image',
        detail: 'From any registry',
        icon: Box,
      },
      {
        id: 'database',
        label: 'Database',
        detail: 'PostgreSQL, MySQL, MongoDB, Redis and more',
        icon: Database,
      },
      {
        id: 's3',
        label: 'S3 storage',
        detail: 'Buckets for uploads, media and backups',
        icon: HardDrive,
      },
    ],
  },
]
const outside = [
  {
    kind: 'proxy',
    label: 'Proxy an app',
    detail: 'Something you already run',
    icon: ArrowRightToLine,
  },
  {
    kind: 'forward',
    label: 'Forward a port',
    detail: 'Game servers and other TCP or UDP',
    icon: ChevronRight,
  },
]
const choice =
  'flex h-auto w-full items-center justify-start gap-3.5 rounded-lg border px-4 py-2.5 text-left font-normal'

export function NewAppPage({
  kind: wanted,
  project: startProject,
}: {
  kind?: string
  project?: string
}) {
  const { user, space } = useWorkspace()
  const kind =
    groups.flatMap((group) => group.items).find((item) => item.id === wanted)
      ?.id ?? 'git'
  const tunnels = space === ownSpace && hasServer(user, 'connectors.manage')
  const option = (active: boolean) =>
    cn(
      choice,
      active
        ? 'border-primary bg-accent'
        : 'border-border bg-card hover:bg-hover',
    )
  const body = (Icon: LucideIcon, label: string, detail: string) => (
    <>
      <Icon
        className="size-[18px] shrink-0 text-muted-foreground"
        aria-hidden="true"
      />
      <span className="min-w-0">
        <span className="block font-semibold text-foreground">{label}</span>
        <span className="block text-[13px] text-muted-foreground">
          {detail}
        </span>
      </span>
    </>
  )
  return (
    <Page title="New" crumbs={[{ label: 'Apps', to: '/apps' }]}>
      <div className="grid items-start gap-7 desk:grid-cols-[300px_minmax(0,1fr)]">
        <nav aria-label="What to add" className="flex flex-col gap-6">
          {groups.map((group) => (
            <div key={group.title} className="flex flex-col gap-2">
              <p className="text-[13px] text-muted-foreground">{group.title}</p>
              {group.items.map((item) => (
                <Link
                  key={item.id}
                  to="/apps/new"
                  search={{ kind: item.id, project: startProject }}
                  aria-current={item.id === kind ? 'true' : undefined}
                  className={option(item.id === kind)}
                >
                  {body(item.icon, item.label, item.detail)}
                </Link>
              ))}
            </div>
          ))}
          {tunnels && (
            <div className="flex flex-col gap-2">
              <p className="text-[13px] text-muted-foreground">
                Already running
              </p>
              {outside.map((item) => (
                <Link
                  key={item.kind}
                  to="/public-access"
                  search={{ kind: item.kind }}
                  className={option(false)}
                >
                  {body(item.icon, item.label, item.detail)}
                </Link>
              ))}
            </div>
          )}
        </nav>
        <NewForm
          // Another kind or space starts over, a created app stays behind it.
          key={`${kind}/${space}`}
          kind={kind}
          startProject={startProject}
        />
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
  git: 'Deploy from Git',
  compose: 'Run a Compose file',
  site: 'Upload a site',
  image: 'Run a Docker image',
  database: 'Create a database',
  s3: 'Create S3 storage',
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
    const hostname = canAddress ? address.trim().toLowerCase() : ''
    await run('create', async () => {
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
  return (
    <Form
      onSubmit={(event) => void submit(event)}
      className="flex min-w-0 flex-col gap-5 rounded-xl border border-border bg-card p-6"
    >
      <h2>{titles[kind]}</h2>
      {kind === 'git' && (
        <>
          <RepositoryLink
            link={link}
            onLink={setLink}
            check={check}
            where={where}
            prepare={create}
          />
          {found && source && (
            <>
              {found.branches.length > 1 && (
                <Field className="max-w-sm">
                  <FieldLabel>Branch</FieldLabel>
                  <SearchSelect
                    value={source.branch}
                    onChange={(event) =>
                      setSource({ ...source, branch: event.target.value })
                    }
                  >
                    {found.branches.map((branch) => (
                      <option key={branch}>{branch}</option>
                    ))}
                  </SearchSelect>
                </Field>
              )}
              {options.length > 1 && (
                <RepositoryDeploymentOptions
                  value={source}
                  options={options}
                  onChange={setSource}
                />
              )}
              {options.length === 1 && (
                <p className="text-[13px] text-muted-foreground">
                  {options[0]!.reason}
                </p>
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
            </>
          )}
        </>
      )}
      {kind === 'image' && (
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
          , a community version of MinIO, with its own random password. The
          files stay on the server you choose, and Kloud does not back them up.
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
            To change to another main version later, restore a backup into a new
            database.
          </FieldDescription>
        </Field>
      )}
      <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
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
            {alone && <option value="">None, keep it standalone</option>}
            {targets.map((item) => (
              <option key={item.slug} value={item.slug}>
                {item.name}
              </option>
            ))}
          </SearchSelect>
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
              placeholder={kind === 's3' ? 's3.example.com' : 'app.example.com'}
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
        {canAddress && address && !files && kind !== 's3' && (
          <Field>
            <FieldLabel>Port the app listens on</FieldLabel>
            <Input
              type="number"
              required
              min={1}
              max={65535}
              placeholder="3000"
              value={port}
              onChange={(event) => setPort(event.target.value)}
            />
          </Field>
        )}
      </div>
      {stack && (
        <p className="text-[13px] text-muted-foreground">
          You can give its services an address under Domains after the first
          deployment.
        </p>
      )}
      {kind !== 'database' && (
        <CollapsibleSection title="More options">
          <div className="flex flex-col gap-5">
            {kind === 'site' && (
              <Field orientation="horizontal">
                <Checkbox
                  checked={spa}
                  onCheckedChange={(value) => setSpa(value === true)}
                />
                <FieldLabel>
                  Single-page app: unknown addresses open index.html
                </FieldLabel>
              </Field>
            )}
            {kind !== 'site' && kind !== 's3' && (
              <div className="flex flex-col gap-2">
                <h3 className="text-sm font-semibold">Variables</h3>
                <EnvironmentEditor
                  value={environment}
                  types={variableTypes}
                  builds={kind === 'git' ? source?.kind : undefined}
                  asked={
                    source?.dockerfile
                      ? dockerfileArguments(source.dockerfile)
                      : source &&
                        options.find((item) => matches(source, item))?.arguments
                  }
                  onChange={(values, types) => {
                    setEnvironment(values)
                    setVariableTypes(types)
                  }}
                  allowPlaintext
                />
              </div>
            )}
            {!stack && (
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
            )}
            {kind === 'image' && (
              <div className="grid gap-4 sm:grid-cols-3">
                {(['server', 'username', 'password'] as const).map((field) => (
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
                      placeholder={field === 'server' ? 'ghcr.io' : undefined}
                      value={registry[field]}
                      onChange={(event) =>
                        setRegistry({
                          ...registry,
                          [field]: event.target.value,
                        })
                      }
                    />
                  </Field>
                ))}
              </div>
            )}
          </div>
        </CollapsibleSection>
      )}
      <ErrorMessage message={error || hostsError} />
      {usable && !usable.length && (
        <p role="status" className="text-[13px] text-muted-foreground">
          {kind === 'database'
            ? hosts?.some((item) => item.capabilities.includes('postgres'))
              ? `Update the connector on your server to run ${databaseEngines[engine].label}.`
              : 'No connected server can run databases yet.'
            : kind === 's3' && hosts?.length
              ? 'Update the connector on your server to run S3 storage.'
              : 'No server is connected yet, and apps need one to run on.'}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
        {progress && (
          <span role="status" className="mr-auto text-[13px] text-dim">
            {progress}
          </span>
        )}
        <Button type="button" disabled={!!busy} onClick={() => void cancel()}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={!!busy || !host || (kind === 'git' && check.checking)}
        >
          {busy === 'create'
            ? 'Working…'
            : kind === 'database' || kind === 's3'
              ? 'Create'
              : 'Deploy'}
        </Button>
      </div>
    </Form>
  )
}
