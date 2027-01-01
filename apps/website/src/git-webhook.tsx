import { useState } from 'react'
import { api } from './api'
import { ErrorMessage, usePolling } from './components'
import { Card, CardContent, CardHeader, CardTitle } from './components/ui/card'
import { Button, Checkbox, Input } from './components/ui/controls'
import { Field, FieldLabel } from './components/ui/field'

export function GitWebhook({
  project,
  slug,
}: {
  project: string
  slug: string
}) {
  const path = `/projects/${project}/applications/${slug}/deployment`
  const [refresh, setRefresh] = useState(0)
  const { data } = usePolling<{
    webhook_url: string
    config: { enabled: boolean }
  } | null>(path, refresh)
  const [secret, setSecret] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  if (!data) return null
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
          className="flex items-center gap-2"
        >
          <Checkbox
            checked={data.config.enabled}
            disabled={busy}
            onCheckedChange={(v) => {
              setBusy(true)
              setError('')
              void api(
                `/projects/${project}/services/${slug}/automatic-deployment`,
                'PUT',
                { enabled: v === true },
              )
                .then(() => setRefresh((n) => n + 1))
                .catch((e) => setError(e.message))
                .finally(() => setBusy(false))
            }}
          />
          <FieldLabel>
            Automatically deploy signed pushes to this app
          </FieldLabel>
        </Field>
        <Field>
          <FieldLabel>Webhook URL</FieldLabel>
          <Input readOnly value={data.webhook_url} />
        </Field>
        <p className="text-xs text-muted-foreground">
          {data.config.enabled
            ? 'Signed pushes deploy the active revision.'
            : 'Automatic deployments are disabled; manual deployments remain available.'}{' '}
          Configure a GitHub push webhook using this URL and the generated
          secret.
        </p>
        <Button
          type="button"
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
            <span className="text-xs">
              Update GitHub immediately. The previous secret is invalid.
            </span>
          </Field>
        )}
        <ErrorMessage message={error} />
      </CardContent>
    </Card>
  )
}
