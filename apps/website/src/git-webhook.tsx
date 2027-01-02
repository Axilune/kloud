import { ExternalLink } from 'lucide-react'
import { useState } from 'react'
import { api } from './api'
import { ErrorMessage, usePolling } from './components'
import { StateMark } from './components/state-mark'
import { Card, CardContent, CardHeader, CardTitle } from './components/ui/card'
import { Button, Input } from './components/ui/controls'
import { Field, FieldDescription, FieldLabel } from './components/ui/field'
import { Switch } from './components/ui/switch'
import { CollapsibleSection } from './components/ui/collapsible'

interface Hook {
  webhook_url: string
  webhook_mode: string
  webhook_error: string | null
  webhook_checked: string | null
  webhook_seen: string | null
  /** What someone chose here. Empty until then. */
  auto_deploy: boolean | null
  /** The address that the GitHub App calls, and where to change it on GitHub. */
  app_hook: string | null
  app_ready: boolean | null
  app_settings: string | null
  config: { enabled: boolean; branch: string }
}
/** Whether pushes get here, as far as Kloud can tell. */
export function hookState(hook: Hook, now = Date.now()) {
  if (!(hook.auto_deploy ?? hook.config.enabled))
    return {
      state: 'stopped' as const,
      label: 'Off',
      detail:
        'Kloud ignores new pushes. Deploying by hand or through the API still works.',
    }
  if (hook.webhook_error)
    return {
      state: 'failed' as const,
      label: 'Pushes do not arrive',
      detail: hook.webhook_error,
    }
  const app = hook.webhook_mode === 'app'
  const checked = hook.webhook_checked ? Date.parse(hook.webhook_checked) : 0
  const seen = hook.webhook_seen ? Date.parse(hook.webhook_seen) : 0
  if (seen && (app || seen >= checked))
    return {
      state: 'running' as const,
      label: 'Working',
      detail: `Pushes to ${hook.config.branch} deploy on their own. ${app ? 'GitHub' : 'The Git server'} last called Kloud on ${new Date(seen).toLocaleString()}.`,
    }
  // It calls within seconds after a webhook was added to the repository.
  if (checked && hook.webhook_mode === 'automatic' && now - checked > 120000)
    return {
      state: 'failed' as const,
      label: 'Nothing arrived yet',
      detail:
        'The Git server has not called Kloud since this was set up. Check that the address below opens from the internet.',
    }
  return {
    state: 'deploying' as const,
    label: 'Waiting for the first push',
    detail: 'It is set up. The next push shows whether it gets through.',
  }
}

export function GitWebhook({
  project,
  slug,
}: {
  project: string
  slug: string
}) {
  const path = `/projects/${project}/applications/${slug}/deployment`
  const [refresh, setRefresh] = useState(0)
  const { data } = usePolling<Hook | null>(path, refresh)
  const [secret, setSecret] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  if (!data) return null
  const { state, label, detail } = hookState(data)
  return (
    <Card size="compact" className="flex flex-col gap-3">
      <CardHeader>
        <CardTitle asChild>
          <h2 className="font-semibold">Push deployments</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <Field
          data-disabled={busy}
          orientation="horizontal"
          className="flex items-center gap-3"
        >
          <Switch
            checked={data.auto_deploy ?? data.config.enabled}
            disabled={busy}
            onCheckedChange={(enabled) => {
              setBusy(true)
              setError('')
              void api(
                `/projects/${project}/services/${slug}/automatic-deployment`,
                'PUT',
                { enabled },
              )
                .catch((e) => setError(e.message))
                .finally(() => {
                  setRefresh((n) => n + 1)
                  setBusy(false)
                })
            }}
          />
          <FieldLabel>Deploy when something is pushed</FieldLabel>
        </Field>
        <div role="status" className="flex flex-col gap-1">
          <StateMark state={state} label={label} />
          <p className="break-words text-[13px] text-muted-foreground">
            {detail}
          </p>
        </div>
        <ErrorMessage message={error} />
        {data.app_hook && !data.app_ready && (
          <div className="flex flex-col items-start gap-2 text-[13px] text-muted-foreground">
            <p>
              Your GitHub App was made before it could send pushes itself. Until
              it does, Kloud adds a webhook to each repository. To change that
              for all of them, open the app on GitHub, turn on{' '}
              <strong>Active</strong> under Webhook, and choose{' '}
              <strong>Push</strong> under Permissions &amp; events.
            </p>
            {data.app_settings && (
              <Button asChild>
                <a href={data.app_settings} target="_blank" rel="noreferrer">
                  <ExternalLink aria-hidden="true" />
                  Open the app on GitHub
                </a>
              </Button>
            )}
            <Input
              readOnly
              aria-label="Webhook URL of the GitHub App"
              value={data.app_hook}
            />
          </div>
        )}
        {data.webhook_mode !== 'app' && (
          <CollapsibleSection title="Add the webhook yourself">
            <Field>
              <FieldLabel>Webhook URL</FieldLabel>
              <Input readOnly value={data.webhook_url} />
              <FieldDescription>
                Only needed when Kloud may not add it. Use the content type
                application/json, push events and the secret.
              </FieldDescription>
            </Field>
            <Button
              type="button"
              className="self-start"
              disabled={busy}
              onClick={() => {
                setBusy(true)
                setError('')
                void api<{ webhook_secret: string }>(path, 'POST')
                  .then((value) => setSecret(value.webhook_secret))
                  .catch((e) => setError(e.message))
                  .finally(() => setBusy(false))
              }}
            >
              Generate new webhook secret
            </Button>
            {secret && (
              <Field>
                <FieldLabel>Webhook secret, copy it now</FieldLabel>
                <Input readOnly value={secret} />
                <FieldDescription>
                  Change it in the repository as well. The previous secret no
                  longer works.
                </FieldDescription>
              </Field>
            )}
          </CollapsibleSection>
        )}
      </CardContent>
    </Card>
  )
}
