import { SearchSelect } from './components/ui/search-select'
import { CardFieldset } from './components/ui/card'
import { useEffect, useRef, useState } from 'react'
import { GitBranch } from 'lucide-react'
import { api } from './api'
import { Button, Input } from './components/ui/controls'
import {
  Field,
  FieldLegend,
  FieldLabel,
  FieldDescription,
} from './components/ui/field'
import { ErrorMessage } from './components'

export function defaultGithubAppName() {
  const now = new Date()
  const date = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-')
  return `Axilune-Kloud-${date}-${Math.random().toString(36).slice(2, 8)}`
}

// GitHub requires a cross-origin form POST for manifests. This transport form is
// internal to the reusable control; all visible controls use the shared UI.
function submitManifest(popup: Window, action: string, manifest: unknown) {
  const form = document.createElement('form')
  form.method = 'POST'
  form.action = action
  form.target = popup.name
  const input = document.createElement('input')
  input.type = 'hidden'
  input.name = 'manifest'
  input.value = JSON.stringify(manifest)
  form.append(input)
  document.body.append(form)
  form.submit()
  form.remove()
}

interface GithubApp {
  name: string
  organization?: string
  scope: string
  project_access?: boolean
  all_projects?: boolean
  available_projects?: string[]
}
/** Creates and installs a GitHub App in a window of GitHub. */
export function useGithubApp({
  base,
  service,
  onConnected,
  onFailed,
}: {
  base: string
  service?: string
  onConnected: (id: string) => Promise<void>
  onFailed?: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [installUrl, setInstallUrl] = useState('')
  const cleanup = useRef<() => void>(() => {})
  useEffect(() => () => cleanup.current(), [])

  async function connect(settings: GithubApp) {
    const popup = window.open(
      'about:blank',
      `kloud-github-${crypto.randomUUID()}`,
      'popup,width=1000,height=800',
    )
    if (!popup) {
      setError('Allow popups to connect your GitHub App.')
      onFailed?.()
      return
    }
    setError('')
    setInstallUrl('')
    setBusy(true)
    setStatus(
      'Create the app on GitHub, then install it for the repositories you want to use.',
    )
    let expectedState = '',
      callbackOrigin = '',
      processing = false,
      polling = false,
      cancelled = false,
      expiresAt = Date.now() + 15 * 60 * 1000,
      lastPollAt = 0
    const stop = () => {
      cancelled = true
      window.removeEventListener('message', receive)
      window.clearInterval(timer)
      popup.close()
    }
    const fail = (error: unknown) => {
      stop()
      setBusy(false)
      setStatus('')
      setInstallUrl('')
      onFailed?.()
      setError(
        error instanceof Error ? error.message : 'Unable to connect GitHub.',
      )
    }
    const complete = (data: {
      code?: string
      installation_id?: string | number
      setup_action?: string
      error?: string
    }) => {
      if (cancelled || processing) return
      if (data.error) {
        fail(new Error(data.error))
        return
      }
      processing = true
      void (async () => {
        const result = await api<{
          state?: string
          install_url?: string
          id?: string
        }>(`${base}/finish`, 'POST', {
          service,
          state: expectedState,
          ...(data.code ? { code: data.code } : {}),
          ...(data.installation_id
            ? {
                installation_id: Number(data.installation_id),
                setup_action: data.setup_action,
              }
            : {}),
        })
        if (cancelled) return
        if (result.install_url && result.state) {
          expectedState = result.state
          expiresAt = Date.now() + 15 * 60 * 1000
          // GitHub may sever opener references. Continue in the original popup
          // when possible; authenticated status polling handles a lost opener.
          setInstallUrl(result.install_url)
          try {
            popup.location.href = result.install_url
          } catch {
            /* The continuation link is the user-initiated fallback. */
          }
          setStatus(
            'Install the GitHub App and grant access to your repositories.',
          )
          processing = false
        } else if (result.id) {
          await onConnected(result.id)
          if (cancelled) return
          stop()
          setInstallUrl('')
          setBusy(false)
          setStatus('')
        } else throw new Error('GitHub setup returned an incomplete response.')
      })().catch(fail)
    }
    const receive = (event: MessageEvent) => {
      if (
        cancelled ||
        processing ||
        event.source !== popup ||
        event.origin !== callbackOrigin ||
        event.data?.type !== 'kloud-github-app' ||
        event.data.state !== expectedState
      )
        return
      complete(event.data)
    }
    const timer = window.setInterval(() => {
      if (cancelled || processing || polling) return
      if (Date.now() >= expiresAt) {
        fail(new Error('GitHub setup expired. Start again to connect.'))
        return
      }
      if (!expectedState || Date.now() - lastPollAt < 1500) return
      polling = true
      lastPollAt = Date.now()
      const state = expectedState
      void api<{
        callback: {
          code?: string
          installation_id?: number
          setup_action?: string
          error?: string
        } | null
      }>(`${base}/status`, 'POST', { service, state })
        .then((result) => {
          if (!cancelled && state === expectedState && result.callback)
            complete(result.callback)
        })
        .catch((error) => {
          if (!cancelled && !processing && state === expectedState) fail(error)
        })
        .finally(() => {
          polling = false
        })
    }, 500)
    cleanup.current = stop
    window.addEventListener('message', receive)
    try {
      const result = await api<{
        state: string
        action: string
        manifest: { redirect_url: string }
      }>(`${base}/start`, 'POST', {
        service,
        ...settings,
      })
      if (cancelled) return
      expectedState = result.state
      callbackOrigin = new URL(result.manifest.redirect_url).origin
      submitManifest(popup, result.action, result.manifest)
    } catch (error) {
      fail(error)
    }
  }

  const cancel = () => {
    cleanup.current()
    setBusy(false)
    setStatus('')
    setInstallUrl('')
  }
  return { connect, cancel, busy, error, setError, status, installUrl }
}

/** Without a project, the app belongs to the person who connects it. */
export function GithubAppConnect({
  project,
  service,
  onConnected,
  allowShared = false,
}: {
  project?: string
  service?: string
  allowShared?: boolean
  onConnected: (id: string) => Promise<void>
}) {
  const [name, setName] = useState(defaultGithubAppName)
  const [organization, setOrganization] = useState('')
  const [scope, setScope] = useState('personal')
  const [done, setDone] = useState(false)
  const { connect, cancel, busy, error, status, installUrl } = useGithubApp({
    base: project
      ? `/projects/${project}/git-connections/github-app`
      : '/integrations/github-app',
    service,
    onConnected: async (id) => {
      await onConnected(id)
      setDone(true)
    },
    // GitHub remembers a name, so another try needs another one.
    onFailed: () =>
      setName((current) =>
        /^Axilune-Kloud-\d{4}-\d{2}-\d{2}-[a-z0-9]{6}$/.test(current)
          ? defaultGithubAppName()
          : current,
      ),
  })
  return (
    <CardFieldset>
      <FieldLegend variant="label">GitHub App setup</FieldLegend>
      <Field>
        <FieldLabel>GitHub App name</FieldLabel>
        <Input
          value={name}
          disabled={busy}
          maxLength={34}
          onChange={(e) => setName(e.target.value)}
        />
        <FieldDescription>
          GitHub lets you confirm or change the name before creating the app.
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel>GitHub organization (optional)</FieldLabel>
        <Input
          value={organization}
          disabled={busy}
          placeholder="Personal account if left empty"
          onChange={(e) => setOrganization(e.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel>Ownership</FieldLabel>
        <SearchSelect
          value={scope}
          disabled={busy}
          onChange={(e) => setScope(e.target.value)}
        >
          <option value="personal">Personal</option>
          {allowShared && <option value="shared">Shared</option>}
        </SearchSelect>
      </Field>
      <ErrorMessage message={error} />
      {(status || done) && (
        <p role="status" className="text-sm text-muted-foreground">
          {status || 'GitHub connected. Select a repository below.'}
        </p>
      )}
      <Button
        type="button"
        disabled={busy || !name.trim()}
        onClick={() => {
          setDone(false)
          void connect({
            name,
            scope,
            ...(organization.trim()
              ? { organization: organization.trim() }
              : {}),
          })
        }}
      >
        <GitBranch data-icon="inline-start" />
        {busy ? 'Waiting for GitHub…' : 'Create GitHub App'}
      </Button>
      {busy && installUrl && (
        <Button asChild>
          <a href={installUrl} target="_blank" rel="noopener noreferrer">
            Continue GitHub installation
          </a>
        </Button>
      )}
      {busy && (
        <Button type="button" variant="outline" onClick={cancel}>
          Cancel GitHub setup
        </Button>
      )}
    </CardFieldset>
  )
}
