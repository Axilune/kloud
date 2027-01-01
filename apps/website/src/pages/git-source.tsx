import { SearchSelect } from '../components/ui/search-select'
import { useEffect, useState, type ReactNode } from 'react'
import {
  ExternalLink,
  FileKey,
  GitBranch,
  Globe,
  KeyRound,
  Lock,
} from 'lucide-react'
import type { DeploymentConfig } from '@kloud/protocol'
import {
  dockerfileFrameworks,
  dockerfilePrompt,
  dockerfileTemplate,
  packageManagers,
  type DockerfileFramework,
  type PackageManager,
} from '@kloud/protocol/dockerfiles'
import { api } from '../api'
import { ErrorMessage } from '../components'
import { CopyButton } from '../components/copy-button'
import { StateIcon } from '../components/state-mark'
import { Button, Input, Textarea } from '../components/ui/controls'
import { Field, FieldDescription, FieldLabel } from '../components/ui/field'
import { GithubAppConnect } from '../github-app-connect'
import {
  applyOption,
  type DeploymentOption,
} from '../repository-deployment-options'
import { newGitSource } from '../service-configuration'
import { useAction } from '../use-action'

interface Found {
  access: 'connection' | 'public'
  connection_id?: string
  connection?: string
  auto_deploy: boolean
  message?: string
  repository: string
  repository_id: string
  provider_url: string
  branch: string
  branches: string[]
  inspection: {
    framework?: DockerfileFramework | null
    manager?: PackageManager | null
    options?: DeploymentOption[]
  }
}
interface Closed {
  access: 'none'
  repository: string
  provider_url: string
  message: string
  help: {
    can_connect: boolean
    app?: unknown
    ssh_key?: boolean
    approval?: string
    token: {
      provider: 'github' | 'forgejo' | 'git'
      url?: string
      steps: string[]
      note?: string
    }
  }
}
export type LinkAnswer = Found | Closed
export interface Place {
  project: string
  slug: string
}

/** The deployment settings that a checked link stands for. */
export function sourceOf(found: Found, option?: DeploymentOption) {
  const config: DeploymentConfig = {
    ...newGitSource().config,
    connection_id: found.connection_id,
    repository_id: found.connection_id ? found.repository_id : undefined,
    provider_url: found.provider_url,
    repository: found.repository,
    branch: found.branch,
    enabled: found.auto_deploy,
  }
  return option ? applyOption(config, option) : config
}

/** Checks a pasted link shortly after it stops changing. */
export function useLinkCheck(
  url: string,
  where: { made?: Place; project?: string; space?: string },
) {
  const [answer, setAnswer] = useState<LinkAnswer>(),
    [checking, setChecking] = useState(false),
    [error, setError] = useState(''),
    [turn, setTurn] = useState(0)
  const { made, project, space } = where
  const link = url.trim()
  useEffect(() => {
    setAnswer(undefined)
    setError('')
    if (!/[^/\s]+\/[^/\s]+/.test(link)) {
      setChecking(false)
      return
    }
    let cancelled = false
    setChecking(true)
    const timer = window.setTimeout(() => {
      const request = made
        ? api<LinkAnswer>(`/projects/${made.project}/git-link`, 'POST', {
            service: made.slug,
            url: link,
          })
        : api<LinkAnswer>('/git-link', 'POST', {
            url: link,
            ...(project ? { project } : space ? { space } : {}),
          })
      request
        .then((value) => !cancelled && setAnswer(value))
        .catch((e) => !cancelled && setError(e.message))
        .finally(() => !cancelled && setChecking(false))
    }, 500)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [link, made?.project, made?.slug, project, space, turn])
  return { answer, checking, error, again: () => setTurn((n) => n + 1) }
}

/** What Kloud found behind the link, in one line. */
export function LinkStatus({
  answer,
  onConnect,
}: {
  answer: Found
  onConnect?: () => void
}) {
  return (
    <div role="status" className="flex flex-col gap-1 text-[13px]">
      <p className="flex items-center gap-2">
        <StateIcon state="running" />
        {answer.access === 'public'
          ? 'Public repository, ready to deploy'
          : `Using ${answer.connection}`}
      </p>
      <p className="text-muted-foreground">
        {answer.auto_deploy
          ? 'Every push deploys on its own.'
          : 'New pushes do not deploy on their own.'}{' '}
        {!answer.auto_deploy && onConnect && (
          <Button
            type="button"
            variant="link"
            className="h-auto min-h-0 p-0 text-[13px]"
            onClick={onConnect}
          >
            Connect to deploy on push
          </Button>
        )}
      </p>
    </div>
  )
}

type Way = 'auto' | 'password' | 'ssh' | 'app'
const ways: { id: Way; label: string; icon: typeof Lock }[] = [
  { id: 'auto', label: 'Public or already connected', icon: Globe },
  { id: 'password', label: 'Username and password', icon: KeyRound },
  { id: 'ssh', label: 'SSH key', icon: FileKey },
  { id: 'app', label: 'GitHub App', icon: GitBranch },
]
/** The server and repository of a link, as far as it is typed. */
export function readLink(link: string) {
  const text = link.trim()
  const ssh =
    /^ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(text) ??
    /^[^/@:\s]+@([^/:\s]+):(.+)$/.exec(text)
  const web = /^(?:https:\/\/)?([^/@\s]+\.[^/@\s]+)\/([^?#\s]+)$/i.exec(text)
  const [, host, path] = ssh ?? web ?? []
  const repository = path?.replace(/\/+$/, '').replace(/\.git$/, '')
  if (!host || !repository?.includes('/')) return undefined
  return { ssh: !!ssh, host: host.toLowerCase(), repository }
}
/** Takes the name and password out of an address like https://me:token@host. */
export function splitAddress(value: string) {
  const match = /^\s*https:\/\/([^/@\s]*)@(\S*)$/i.exec(value)
  if (!match) return { link: value }
  const [name = '', ...rest] = match[1]!.split(':')
  const plain = (text: string) => {
    try {
      return decodeURIComponent(text)
    } catch {
      return text
    }
  }
  // A token can also be the only thing in front of the address.
  const secret = rest.length ? rest.join(':') : name
  return {
    link: `https://${match[2]}`,
    username: rest.length ? plain(name) : '',
    secret: plain(secret),
  }
}

/** The link of a repository, and how Kloud gets into it. */
export function RepositoryLink({
  link,
  onLink,
  check,
  prepare,
  autoFocus,
}: {
  link: string
  onLink: (link: string) => void
  check: ReturnType<typeof useLinkCheck>
  /** Connections belong to an app, so the app is created first. */
  prepare: () => Promise<Place>
  autoFocus?: boolean
}) {
  const [chosen, setChosen] = useState<Way>(),
    [username, setUsername] = useState(''),
    [secret, setSecret] = useState('')
  const { answer } = check
  const found = answer && answer.access !== 'none' ? answer : undefined
  const closed = answer?.access === 'none' ? answer : undefined
  const target = readLink(link)
  // An SSH address that is not open yet can only need a key.
  const way = chosen ?? (closed && target?.ssh ? 'ssh' : 'auto')
  const connected = () => {
    setChosen(undefined)
    setSecret('')
    check.again()
  }
  return (
    <>
      <Field>
        <FieldLabel>Repository link</FieldLabel>
        <Input
          required
          autoFocus={autoFocus}
          autoComplete="off"
          spellCheck={false}
          placeholder={
            way === 'ssh'
              ? 'git@github.com:you/your-app.git'
              : 'https://github.com/you/your-app'
          }
          value={link}
          onChange={(event) => {
            const parts = splitAddress(event.target.value)
            if (parts.secret) {
              // The password must not stay readable in the link.
              setChosen('password')
              setUsername(parts.username)
              setSecret(parts.secret)
            }
            // A password does not open an SSH address.
            else if (way === 'password' && readLink(parts.link)?.ssh)
              setChosen('ssh')
            onLink(parts.link)
          }}
        />
      </Field>
      <div
        role="group"
        aria-label="How Kloud opens it"
        className="flex flex-col gap-2"
      >
        <span className="text-sm font-medium" aria-hidden="true">
          How Kloud opens it
        </span>
        <div className="flex flex-wrap gap-2">
          {ways
            .filter(
              ({ id }) =>
                id !== 'app' || !target || target.host === 'github.com',
            )
            .map(({ id, label, icon: Icon }) => (
              <Button
                key={id}
                type="button"
                variant="outline"
                aria-pressed={way === id}
                className="aria-pressed:border-primary aria-pressed:bg-accent"
                onClick={() => setChosen(id)}
              >
                <Icon aria-hidden="true" />
                {label}
              </Button>
            ))}
        </div>
      </div>
      {check.checking && (
        <p role="status" className="text-[13px] text-muted-foreground">
          Checking the link…
        </p>
      )}
      <ErrorMessage message={check.error} />
      {found && way === 'auto' && (
        <LinkStatus
          answer={found}
          onConnect={
            found.access === 'public'
              ? () =>
                  setChosen(target?.host === 'github.com' ? 'app' : 'password')
              : undefined
          }
        />
      )}
      {closed && way === 'auto' && (
        <div className="rounded-lg border border-border bg-background p-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <Lock className="size-4" aria-hidden="true" />
            Kloud cannot open this repository
          </h3>
          <p className="mt-1 text-[13px] text-muted-foreground">
            {closed.message}{' '}
            {closed.help.can_connect
              ? 'If it is private, choose another way above.'
              : ''}
          </p>
        </div>
      )}
      {way !== 'auto' && (
        <section
          aria-label={ways.find(({ id }) => id === way)!.label}
          className="flex flex-col gap-3 rounded-lg border border-border bg-background p-4"
        >
          {closed && !closed.help.can_connect ? (
            <p className="text-[13px] text-muted-foreground">
              You cannot add a connection here. Ask the person who runs this
              Kloud for access to this repository.
            </p>
          ) : way === 'password' ? (
            <PasswordAccess
              target={target}
              help={closed?.help}
              origin={answer?.provider_url}
              username={username}
              secret={secret}
              onUsername={setUsername}
              onSecret={setSecret}
              prepare={prepare}
              onConnected={connected}
            />
          ) : way === 'ssh' ? (
            <KeyAccess
              key={target && `${target.host}/${target.repository}`}
              link={link.trim()}
              target={target}
              prepare={prepare}
              onConnected={connected}
            />
          ) : (
            <AppAccess
              ready={!!target}
              prepare={prepare}
              onConnected={connected}
            />
          )}
        </section>
      )}
    </>
  )
}
type Target = ReturnType<typeof readLink>
const Muted = ({ children }: { children: ReactNode }) => (
  <p className="text-[13px] text-muted-foreground">{children}</p>
)

function PasswordAccess({
  target,
  help,
  origin,
  username,
  secret,
  onUsername,
  onSecret,
  prepare,
  onConnected,
}: {
  target: Target
  help?: Closed['help']
  origin?: string
  username: string
  secret: string
  onUsername: (value: string) => void
  onSecret: (value: string) => void
  prepare: () => Promise<Place>
  onConnected: () => void
}) {
  const { busy, error, run } = useAction()
  const github = target?.host === 'github.com'
  const token = help?.token
  const provider = token?.provider ?? (github ? 'github' : 'git')
  const url =
    token?.url ??
    (github
      ? 'https://github.com/settings/personal-access-tokens/new'
      : undefined)
  const save = () =>
    run('save', async () => {
      if (!target) throw new Error('Enter the repository link first.')
      if (!secret.trim()) throw new Error('Enter the password or token first.')
      const place = await prepare()
      await api(`/projects/${place.project}/git-connections`, 'POST', {
        name: `${target.repository.split('/')[0]} on ${target.host}`.slice(
          0,
          100,
        ),
        provider,
        service: place.slug,
        scope: 'personal',
        ...(provider === 'git'
          ? {
              url: `https://${encodeURIComponent(username.trim() || 'oauth2')}:${encodeURIComponent(secret.trim())}@${origin ? new URL(origin).host : target.host}/${target.repository}.git`,
            }
          : { token: secret.trim() }),
        ...(provider === 'forgejo'
          ? { origin, username: username.trim() }
          : {}),
      })
      onConnected()
    })
  return (
    <>
      <Muted>
        {github
          ? 'GitHub does not accept your account password here. Use a personal access token instead.'
          : 'Most Git servers want an access token instead of your real password.'}
      </Muted>
      {token && (
        <ol className="m-0 flex list-decimal flex-col gap-1 pl-5 text-[13px] text-muted-foreground">
          {token.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      )}
      {url && (
        <Button asChild className="self-start">
          <a href={url} target="_blank" rel="noreferrer">
            <ExternalLink aria-hidden="true" />
            Create a token on {target!.host}
          </a>
        </Button>
      )}
      {token?.note && <Muted>{token.note}</Muted>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field>
          <FieldLabel>Username</FieldLabel>
          <Input
            autoComplete="off"
            value={username}
            onChange={(event) => onUsername(event.target.value)}
          />
          {github && (
            <FieldDescription>GitHub does not need it.</FieldDescription>
          )}
        </Field>
        <Field>
          <FieldLabel>Password or access token</FieldLabel>
          <Input
            type="password"
            autoComplete="new-password"
            value={secret}
            onChange={(event) => onSecret(event.target.value)}
          />
          <FieldDescription>
            Stored encrypted and never shown again.
          </FieldDescription>
        </Field>
      </div>
      {help?.approval && <Muted>{help.approval}</Muted>}
      <ErrorMessage message={error} />
      <Button
        type="button"
        className="self-start"
        disabled={!!busy || !target}
        onClick={() => void save()}
      >
        {busy ? 'Checking…' : 'Save and open the repository'}
      </Button>
      {!target && <Muted>Enter the repository link above first.</Muted>}
    </>
  )
}

function KeyAccess({
  link,
  target,
  prepare,
  onConnected,
}: {
  link: string
  target: Target
  prepare: () => Promise<Place>
  onConnected: () => void
}) {
  const [own, setOwn] = useState(false),
    [key, setKey] = useState(''),
    [made, setMade] = useState('')
  const { busy, error, setError, run } = useAction()
  const address =
    target &&
    (target.ssh ? link : `git@${target.host}:${target.repository}.git`)
  const save = () =>
    run('save', async () => {
      if (!target || !address)
        throw new Error('Enter the repository link first.')
      if (own && !key.trim()) throw new Error('Paste your private key first.')
      const place = await prepare()
      const result = await api<{ public_key?: string }>(
        `/projects/${place.project}/git-connections`,
        'POST',
        {
          provider: 'git',
          name: target.repository.slice(0, 100),
          url: address,
          service: place.slug,
          scope: 'personal',
          ...(own ? { private_key: key } : {}),
        },
      )
      setKey('')
      if (result.public_key && !own) setMade(result.public_key)
      else onConnected()
    })
  if (made)
    return (
      <>
        <Field>
          <FieldLabel>Add this key to the repository</FieldLabel>
          <Textarea
            readOnly
            rows={3}
            className="min-h-20 font-mono text-xs"
            value={made}
            onFocus={(event) => event.currentTarget.select()}
          />
          <FieldDescription>
            {target?.host === 'github.com'
              ? 'On GitHub it goes under Settings, Deploy keys. It opens only this repository.'
              : 'It goes under the deploy keys of the repository.'}{' '}
            Read access is enough.
          </FieldDescription>
        </Field>
        <ErrorMessage message={error} />
        <div className="flex flex-wrap gap-2">
          <CopyButton
            variant="secondary"
            text={made}
            label="Copy the key"
            onError={setError}
          >
            Copy the key
          </CopyButton>
          {target?.host === 'github.com' && (
            <Button asChild>
              <a
                href={`https://github.com/${target.repository}/settings/keys/new`}
                target="_blank"
                rel="noreferrer"
              >
                <ExternalLink aria-hidden="true" />
                Open the deploy keys
              </a>
            </Button>
          )}
          <Button type="button" variant="primary" onClick={onConnected}>
            I added the key
          </Button>
        </div>
      </>
    )
  return (
    <>
      <Muted>
        {address ? (
          <>
            Kloud uses <code className="break-all">{address}</code>. If the
            server needs another address, paste it as the link.
          </>
        ) : (
          'Works with GitHub, GitLab and every other Git server.'
        )}{' '}
        Pushes do not deploy on their own with a key.
      </Muted>
      <div className="flex flex-wrap gap-2">
        {[false, true].map((value) => (
          <Button
            key={String(value)}
            type="button"
            variant="outline"
            aria-pressed={own === value}
            className="aria-pressed:border-primary aria-pressed:bg-accent"
            onClick={() => setOwn(value)}
          >
            {value ? 'Use my own key' : 'Create a new key'}
          </Button>
        ))}
      </div>
      {own && (
        <Field>
          <FieldLabel>Private key</FieldLabel>
          <Textarea
            rows={5}
            autoComplete="off"
            spellCheck={false}
            placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
            className="font-mono text-xs"
            value={key}
            onChange={(event) => setKey(event.target.value)}
          />
          <FieldDescription>
            Without a passphrase. Stored encrypted and never shown again.
          </FieldDescription>
        </Field>
      )}
      <ErrorMessage message={error} />
      <Button
        type="button"
        className="self-start"
        disabled={!!busy || !target}
        onClick={() => void save()}
      >
        {busy
          ? 'Saving…'
          : own
            ? 'Save and open the repository'
            : 'Create the key'}
      </Button>
      {!target && <Muted>Enter the repository link above first.</Muted>}
    </>
  )
}

function AppAccess({
  ready,
  prepare,
  onConnected,
}: {
  ready: boolean
  prepare: () => Promise<Place>
  onConnected: () => void
}) {
  const [place, setPlace] = useState<Place>()
  const { busy, error, run } = useAction()
  if (place)
    return (
      <GithubAppConnect
        project={place.project}
        service={place.slug}
        onConnected={async () => onConnected()}
      />
    )
  return (
    <>
      <Muted>
        The best way for GitHub: every push deploys on its own, and you choose
        which repositories Kloud can see.
      </Muted>
      <ErrorMessage message={error} />
      <Button
        type="button"
        className="self-start"
        disabled={!!busy || !ready}
        onClick={() => void run('app', async () => setPlace(await prepare()))}
      >
        Set up a GitHub App
      </Button>
      {!ready && <Muted>Enter the repository link above first.</Muted>}
    </>
  )
}

/** A repository without anything to run still deploys with a ready-made file. */
export function MissingDockerfile({
  found,
  value,
  onChange,
  onRecheck,
}: {
  found: Found
  value?: string
  onChange: (content: string | undefined, port: number | null) => void
  onRecheck: () => void
}) {
  const { framework, manager } = found.inspection
  const [kind, setKind] = useState<DockerfileFramework>(framework ?? 'node'),
    [tool, setTool] = useState<PackageManager>(manager ?? 'npm'),
    [error, setError] = useState('')
  const content = dockerfileTemplate({ framework: kind, manager: tool })
  const use = (next: DockerfileFramework, nextTool: PackageManager) =>
    onChange(
      dockerfileTemplate({ framework: next, manager: nextTool }),
      dockerfileFrameworks[next].port,
    )
  const branch = found.branch.split('/').map(encodeURIComponent).join('/')
  return (
    <section
      aria-label="Dockerfile"
      className="flex flex-col gap-3 rounded-lg border border-border bg-background p-4"
    >
      <div>
        <h3 className="text-sm font-semibold">
          {value
            ? 'Using a ready-made Dockerfile'
            : 'This repository has no Dockerfile'}
        </h3>
        <p className="mt-1 text-[13px] text-muted-foreground">
          {framework
            ? `It looks like ${dockerfileFrameworks[framework].label} with ${tool}. Kloud has a ready-made Dockerfile for that.`
            : 'Choose what the app is made with, and Kloud brings a Dockerfile for it.'}
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field>
          <FieldLabel>Made with</FieldLabel>
          <SearchSelect
            value={kind}
            onChange={(event) => {
              const next = event.target.value as DockerfileFramework
              setKind(next)
              if (value) use(next, tool)
            }}
          >
            {Object.entries(dockerfileFrameworks).map(([id, { label }]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </SearchSelect>
        </Field>
        <Field>
          <FieldLabel>Package manager</FieldLabel>
          <SearchSelect
            value={tool}
            onChange={(event) => {
              const next = event.target.value as PackageManager
              setTool(next)
              if (value) use(kind, next)
            }}
          >
            {packageManagers.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </SearchSelect>
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {value ? (
          <Button type="button" onClick={() => onChange(undefined, null)}>
            Do not use it
          </Button>
        ) : (
          <Button type="button" onClick={() => use(kind, tool)}>
            Use the ready-made one
          </Button>
        )}
        {found.provider_url === 'https://github.com' && (
          <Button asChild variant="outline">
            <a
              href={`https://github.com/${found.repository}/new/${branch}?filename=Dockerfile&value=${encodeURIComponent(content)}`}
              target="_blank"
              rel="noreferrer"
            >
              <GitBranch aria-hidden="true" />
              Commit it to the repository
            </a>
          </Button>
        )}
        <Button type="button" variant="ghost" onClick={onRecheck}>
          Check again
        </Button>
        <CopyButton
          label="Copy a prompt for your AI agent"
          onError={setError}
          text={dockerfilePrompt({
            repository: found.repository,
            framework,
            manager,
          })}
        >
          Copy a prompt for your AI agent
        </CopyButton>
      </div>
      <ErrorMessage message={error} />
    </section>
  )
}
