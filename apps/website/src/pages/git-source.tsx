import { SearchSelect } from '../components/ui/search-select'
import { useEffect, useState } from 'react'
import { ExternalLink, GitBranch, KeyRound, Lock } from 'lucide-react'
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
import { Button, Input } from '../components/ui/controls'
import { Field, FieldDescription, FieldLabel } from '../components/ui/field'
import { GitAddressConnect } from '../git-address-connect'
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

/** Ways to open a repository that Kloud cannot read yet. */
export function ConnectRepository({
  link,
  answer,
  prepare,
  onConnected,
}: {
  link: string
  answer: Closed | { repository: string; provider_url: string }
  /** Connections belong to an app, so the app is created first. */
  prepare: () => Promise<Place>
  onConnected: () => void
}) {
  const [way, setWay] = useState<'app' | 'token' | 'ssh'>(),
    [place, setPlace] = useState<Place>()
  const { busy, error, run } = useAction()
  const host = new URL(answer.provider_url).hostname
  const github = host === 'github.com'
  const help = 'help' in answer ? answer.help : undefined
  const token = help?.token
  const choose = (next: 'app' | 'token' | 'ssh') =>
    void run(next, async () => {
      setPlace(await prepare())
      setWay(next)
    })
  const base = place && `/projects/${place.project}/git-connections`
  async function saveToken(container: HTMLElement) {
    const read = (name: string) =>
      (
        container.querySelector(`[name="${name}"]`) as HTMLInputElement | null
      )?.value.trim() ?? ''
    const provider = token?.provider ?? (github ? 'github' : 'git')
    const secret = read('git-token'),
      username = read('git-username')
    await run('save', async () => {
      if (!secret) throw new Error('Paste the token first.')
      await api(base!, 'POST', {
        name: `${answer.repository.split('/')[0]} on ${host}`.slice(0, 100),
        provider,
        service: place!.slug,
        scope: 'personal',
        ...(provider === 'git'
          ? {
              url: `https://${encodeURIComponent(username || 'oauth2')}:${encodeURIComponent(secret)}@${host}/${answer.repository}.git`,
            }
          : { token: secret }),
        ...(provider === 'forgejo'
          ? { origin: answer.provider_url, username }
          : {}),
      })
      onConnected()
    })
  }
  return (
    <section
      aria-label="Connect the repository"
      className="flex flex-col gap-3 rounded-lg border border-border bg-background p-4"
    >
      {'message' in answer && (
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <Lock className="size-4" aria-hidden="true" />
            Kloud cannot open this repository
          </h3>
          <p className="mt-1 text-[13px] text-muted-foreground">
            {answer.message}
          </p>
        </div>
      )}
      {help && !help.can_connect ? (
        <p className="text-[13px] text-muted-foreground">
          You cannot add a connection here. Ask the person who runs this Kloud
          for access to this repository.
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {github && (
            <Button
              type="button"
              aria-pressed={way === 'app'}
              disabled={!!busy}
              onClick={() => choose('app')}
            >
              <GitBranch aria-hidden="true" />
              Set up a GitHub App
            </Button>
          )}
          <Button
            type="button"
            aria-pressed={way === 'token'}
            disabled={!!busy}
            onClick={() => choose('token')}
          >
            <KeyRound aria-hidden="true" />
            Use an access token
          </Button>
          <Button
            type="button"
            variant="ghost"
            aria-pressed={way === 'ssh'}
            disabled={!!busy}
            onClick={() => choose('ssh')}
          >
            Use an SSH key
          </Button>
        </div>
      )}
      {help?.approval && (
        <p className="text-[13px] text-muted-foreground">{help.approval}</p>
      )}
      {place && way === 'app' && (
        <GithubAppConnect
          project={place.project}
          service={place.slug}
          onConnected={async () => onConnected()}
        />
      )}
      {place && way === 'token' && (
        <div className="flex flex-col gap-3">
          {token && (
            <ol className="m-0 flex list-decimal flex-col gap-1 pl-5 text-[13px] text-muted-foreground">
              {token.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          )}
          {(token?.url || github) && (
            <Button asChild className="self-start">
              <a
                href={
                  token?.url ??
                  'https://github.com/settings/personal-access-tokens/new'
                }
                target="_blank"
                rel="noreferrer"
              >
                <ExternalLink aria-hidden="true" />
                Create a token on {host}
              </a>
            </Button>
          )}
          {token?.note && (
            <p className="text-[13px] text-muted-foreground">{token.note}</p>
          )}
          {(token?.provider ?? (github ? 'github' : 'git')) !== 'github' && (
            <Field>
              <FieldLabel>Your username on {host}</FieldLabel>
              <Input name="git-username" autoComplete="off" />
            </Field>
          )}
          <Field>
            <FieldLabel>Access token</FieldLabel>
            <Input
              name="git-token"
              type="password"
              autoComplete="new-password"
            />
            <FieldDescription>
              Stored encrypted and never shown again.
            </FieldDescription>
          </Field>
          <Button
            type="button"
            className="self-start"
            disabled={!!busy}
            onClick={(event) =>
              void saveToken(event.currentTarget.parentElement!)
            }
          >
            {busy === 'save' ? 'Checking…' : 'Save and check again'}
          </Button>
        </div>
      )}
      {base && place && way === 'ssh' && (
        <>
          <p className="text-[13px] text-muted-foreground">
            Enter the SSH address of {link}. Pushes do not deploy on their own
            with a key.
          </p>
          <GitAddressConnect
            path={base}
            service={place.slug}
            allowShared={false}
            onConnected={async () => onConnected()}
          />
        </>
      )}
      <ErrorMessage message={error} />
    </section>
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
