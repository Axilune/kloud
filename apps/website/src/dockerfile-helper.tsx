import { copyText } from './copy-text'
import { SearchSelect } from './components/ui/search-select'
import { useEffect, useState } from 'react'
import type { DeploymentConfig } from '@kloud/protocol'
import {
  dockerfileFrameworks,
  dockerfilePrompt,
  dockerfileTemplate,
  packageManagers,
  type DockerfileFramework,
  type PackageManager,
} from '@kloud/protocol/dockerfiles'
import { Bot, Copy, ExternalLink, GitCommitHorizontal } from 'lucide-react'
import { api } from './api'
import { ErrorMessage } from './components'
import { Button, Textarea } from './components/ui/controls'
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from './components/ui/field'

/** Offers a Dockerfile for a repository that has none. */
export function DockerfileHelper({
  commitPath,
  service,
  provider,
  framework,
  manager,
  value,
  onChange,
  onCommitted,
}: {
  commitPath: string
  service: string
  provider?: string
  framework: DockerfileFramework | null
  manager: PackageManager | null
  value: DeploymentConfig
  onChange: (value: DeploymentConfig) => void
  onCommitted: (value: DeploymentConfig) => Promise<void>
}) {
  const [kind, setKind] = useState<DockerfileFramework>(framework ?? 'node'),
    [tool, setTool] = useState<PackageManager>(manager ?? 'npm')
  // With the repository root as context, the app may live in a subfolder.
  const app = value.context === '.' && value.app_root ? value.app_root : '.'
  const template = dockerfileTemplate({ framework: kind, manager: tool, app })
  const [content, setContent] = useState(value.dockerfile ?? template)
  const [message, setMessage] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!value.dockerfile) setContent(template)
  }, [template])
  const path = value.kind === 'dockerfile' ? value.build_file : 'Dockerfile'
  const target: DeploymentConfig = {
    ...value,
    kind: 'dockerfile',
    static: undefined,
    build_file: path,
  }
  async function copy(text: string, done: string) {
    setError('')
    try {
      await copyText(text)
      setMessage(done)
    } catch {
      setError('Copying was blocked by the browser. Select the text instead.')
    }
  }
  async function commit() {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await api(commitPath, 'POST', {
        service,
        repository: value.repository,
        branch: value.branch,
        path,
        content,
      })
      await onCommitted({ ...target, dockerfile: undefined })
      setMessage(`Committed ${path} to ${value.branch}.`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to commit the file')
    } finally {
      setBusy(false)
    }
  }
  const port = dockerfileFrameworks[kind].port
  return (
    <FieldGroup className="gap-4 rounded-md border border-border p-3">
      <div>
        <p className="font-medium">
          {value.dockerfile
            ? 'This service uses a Dockerfile saved in Kloud'
            : 'No Dockerfile yet? Start from one of these'}
        </p>
        <p className="text-sm text-muted-foreground">
          Edit it if needed, then use it for this service only or commit it to
          the repository.
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="dockerfile-framework">App type</FieldLabel>
          <SearchSelect
            id="dockerfile-framework"
            value={kind}
            onChange={(e) => {
              const next = e.target.value as DockerfileFramework
              setKind(next)
              setContent(
                dockerfileTemplate({ framework: next, manager: tool, app }),
              )
            }}
          >
            {Object.entries(dockerfileFrameworks).map(([key, { label }]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </SearchSelect>
        </Field>
        <Field>
          <FieldLabel htmlFor="dockerfile-manager">Package manager</FieldLabel>
          <SearchSelect
            id="dockerfile-manager"
            value={tool}
            onChange={(e) => {
              const next = e.target.value as PackageManager
              setTool(next)
              setContent(
                dockerfileTemplate({ framework: kind, manager: next, app }),
              )
            }}
          >
            {packageManagers.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </SearchSelect>
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor="dockerfile-content">Dockerfile</FieldLabel>
        <Textarea
          id="dockerfile-content"
          rows={16}
          spellCheck={false}
          maxLength={32768}
          className="font-mono text-xs"
          value={content}
          onChange={(e) => setContent(e.target.value)}
        />
        <FieldDescription>
          {port
            ? `Use container port ${port} when you add a domain.`
            : 'Bots and workers need no port or domain.'}
          {kind === 'svelte' &&
            ' SvelteKit needs @sveltejs/adapter-node for this file.'}
        </FieldDescription>
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          disabled={busy || !content.trim() || content === value.dockerfile}
          onClick={() => {
            onChange({ ...target, dockerfile: content })
            setMessage('Selected for this service. Save the draft to keep it.')
          }}
        >
          {value.dockerfile
            ? 'Update for this service'
            : 'Use for this service'}
        </Button>
        {provider === 'github_app' ? (
          <Button asChild variant="outline">
            <a
              href={`https://github.com/${value.repository}/new/${value.branch.split('/').map(encodeURIComponent).join('/')}?filename=${encodeURIComponent(path)}&value=${encodeURIComponent(content)}`}
              target="_blank"
              rel="noreferrer"
            >
              <ExternalLink data-icon="inline-start" />
              Commit on GitHub
            </a>
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            disabled={busy || !content.trim()}
            onClick={() => void commit()}
          >
            <GitCommitHorizontal data-icon="inline-start" />
            Commit to {value.branch}
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          onClick={() => void copy(content, 'Dockerfile copied.')}
        >
          <Copy data-icon="inline-start" />
          Copy file
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() =>
            void copy(
              dockerfilePrompt({
                repository: value.repository,
                build_file: path,
                context: value.kind === 'static' ? '.' : value.context,
                app: value.app_root,
                framework,
                manager,
              }),
              'Prompt copied. Paste it into your coding agent.',
            )
          }
        >
          <Bot data-icon="inline-start" />
          Copy AI prompt
        </Button>
        {value.dockerfile && (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              onChange({ ...value, dockerfile: undefined })
              setMessage(`The build uses ${path} from the repository.`)
            }}
          >
            Use the repository file instead
          </Button>
        )}
      </div>
      <ErrorMessage message={error} />
      <p role="status" className="text-sm text-muted-foreground">
        {message}
      </p>
    </FieldGroup>
  )
}
