import { SearchSelect } from './components/ui/search-select'
import { useState } from 'react'
import { api } from './api'
import { ErrorMessage } from './components'
import { Button, Input, Textarea } from './components/ui/controls'
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from './components/ui/field'

const isSsh = (url: string) =>
  /^ssh:\/\//i.test(url.trim()) || /^[^/@:]+@[^/:]+:/.test(url.trim())

/** Adds a repository by HTTPS address or SSH key, without a provider account. */
export function GitAddressConnect({
  path,
  service,
  allowShared,
  onConnected,
}: {
  path: string
  service: string
  allowShared: boolean
  onConnected: (
    connection: { id: string; url: string },
    ready: boolean,
  ) => Promise<void>
}) {
  const [url, setUrl] = useState(''),
    [key, setKey] = useState(''),
    [scope, setScope] = useState('personal'),
    [created, setCreated] = useState<{
      id: string
      url: string
      public_key: string
    }>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const ssh = isSsh(url)
  async function act(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to add the repository')
    } finally {
      setBusy(false)
    }
  }
  if (created)
    return (
      <FieldGroup className="gap-3 rounded-md border border-border p-3">
        <Field>
          <FieldLabel htmlFor="deploy-key">Deploy key</FieldLabel>
          <Textarea
            id="deploy-key"
            readOnly
            rows={3}
            className="font-mono text-xs"
            value={created.public_key}
            onFocus={(e) => e.currentTarget.select()}
          />
          <FieldDescription>
            Add this as a deploy key in the repository settings. Read access is
            enough, unless you want to commit a Dockerfile from here.
          </FieldDescription>
        </Field>
        <ErrorMessage message={error} />
        <Button
          type="button"
          disabled={busy}
          onClick={() => void act(() => onConnected(created, true))}
        >
          I added the key, continue
        </Button>
      </FieldGroup>
    )
  return (
    <FieldGroup className="gap-3 rounded-md border border-border p-3">
      <Field>
        <FieldLabel htmlFor="git-address">Repository address</FieldLabel>
        <Input
          id="git-address"
          autoComplete="off"
          spellCheck={false}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="git@github.com:owner/repo.git"
        />
        <FieldDescription>
          SSH, or HTTPS such as
          https://username:token@github.com/owner/repo.git. A token in the
          address is stored encrypted and never shown again.
        </FieldDescription>
      </Field>
      {ssh && (
        <Field>
          <FieldLabel htmlFor="git-key">SSH private key (optional)</FieldLabel>
          <Textarea
            id="git-key"
            rows={4}
            autoComplete="off"
            spellCheck={false}
            className="font-mono text-xs"
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
          <FieldDescription>
            Leave this empty and Kloud creates a new key for you.
          </FieldDescription>
        </Field>
      )}
      {allowShared && (
        <Field>
          <FieldLabel htmlFor="git-address-scope">Ownership</FieldLabel>
          <SearchSelect
            id="git-address-scope"
            value={scope}
            onChange={(e) => setScope(e.target.value)}
          >
            <option value="personal">Personal</option>
            <option value="shared">Shared</option>
          </SearchSelect>
        </Field>
      )}
      <ErrorMessage message={error} />
      <Button
        type="button"
        disabled={busy || !url.trim()}
        onClick={() =>
          void act(async () => {
            const name =
              url
                .trim()
                .replace(/\/+$/, '')
                .replace(/\.git$/, '')
                .split(/[/:]/)
                .slice(-2)
                .join('/')
                .slice(0, 100) || 'Repository'
            const result = await api<{
              id: string
              url: string
              public_key?: string
            }>(path, 'POST', {
              provider: 'git',
              name: name.includes('@') ? 'Repository' : name,
              url: url.trim(),
              service,
              scope,
              ...(ssh && key.trim() ? { private_key: key } : {}),
            })
            // Neither secret is needed in the page after it was saved.
            setUrl('')
            setKey('')
            if (result.public_key && !key.trim())
              setCreated({ ...result, public_key: result.public_key })
            else await onConnected(result, true)
          })
        }
      >
        Add repository
      </Button>
    </FieldGroup>
  )
}
