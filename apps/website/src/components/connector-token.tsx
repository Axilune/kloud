import { imageTag } from '@kloud/protocol/version'
import { copyText } from '../copy-text'
import { useEffect, useId, useRef, useState } from 'react'
import { Check, Copy, KeyRound, X } from 'lucide-react'
import { Alert, AlertTitle, AlertDescription } from './ui/alert'
import { useKloudVersion } from '../kloud-version'
import { Button, Input, Textarea } from './ui/controls'
import { Field, FieldLabel } from './ui/field'
import { usePolling } from '../components'
import type { Organization } from '../api'

/** One paste on a new Linux server. The file comes from this dashboard. */
export function connectorSetup(
  apiUrl: string,
  token: string,
  origin: string,
  /** The images of the dashboard, so that the server starts with the same. */
  release: string | null,
  folder = '/data/kloud',
) {
  const reachable = (value: string) => {
    const url = new URL(value)
    // Inside the container, localhost is the container itself.
    if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      url.hostname = 'host.docker.internal'
    return url.href
  }
  return [
    `mkdir -p ${folder} && cd ${folder}`,
    `curl -fsSL ${origin}/install/compose.connector.yaml -o compose.connector.yaml`,
    `(umask 077; printf 'API_URL=%s\\nCONNECTOR_TOKEN=%s\\n${release ? `KLOUD_VERSION=${release}\\n` : ''}DEPLOYMENTS_DIR=${folder}/deployments\\nBACKUP_DISK_ROOT=${folder}/backups\\nBACKUP_STAGING_ROOT=${folder}/database-staging\\n' '${reachable(apiUrl)}' '${token}' > .env)`,
    'docker compose -f compose.connector.yaml up -d',
  ].join('\n')
}

/**
 * Brings any connector to the images of the dashboard, also one from a time
 * when the images had another name. The token and the data stay.
 */
export const connectorUpdate = (
  origin: string,
  release: string,
  folder = '/data/kloud',
) =>
  [
    `cd ${folder}`,
    'cp compose.connector.yaml compose.connector.yaml.old',
    `curl -fsSL ${origin}/install/compose.connector.yaml -o compose.connector.yaml`,
    `sed -i -E '/^(CONNECTOR_IMAGE|DEPLOYMENTS_HELPER_IMAGE|KLOUD_VERSION)=/d' .env && printf '\\nKLOUD_VERSION=${release}\\n' >> .env`,
    'docker compose -f compose.connector.yaml pull && docker compose -f compose.connector.yaml up -d',
  ].join('\n')

export function ConnectorToken({
  token,
  onDismiss,
  rotated = false,
}: {
  token: string
  onDismiss: () => void
  rotated?: boolean
}) {
  const { data: organization } = usePolling<Organization>(
    '/organizations/current',
  )
  const descriptionId = useId()
  const input = useRef<HTMLInputElement>(null)
  const { now } = useKloudVersion()
  const release = now ? imageTag(now) : null
  const [status, setStatus] = useState('')
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      input.current?.closest('[data-slot="alert"]')?.scrollIntoView({
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
          ? 'instant'
          : 'smooth',
        block: 'center',
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [])

  async function copy(source: HTMLElement, pointer: boolean) {
    try {
      await copyText(token)
      input.current?.setSelectionRange(0, 0)
      if (pointer && document.activeElement === source) source.blur()
      setCopied(true)
      setStatus('Token copied to clipboard.')
    } catch {
      setCopied(false)
      input.current?.focus()
      input.current?.select()
      setStatus(
        'Unable to copy automatically. Copy the selected token manually.',
      )
    }
  }

  return (
    <Alert>
      <KeyRound aria-hidden="true" />
      <AlertTitle>Connector token {rotated ? 'rotated' : 'created'}</AlertTitle>
      <AlertDescription className="w-full min-w-0">
        <p id={descriptionId}>
          Copy and save this token now. It is shown only once and is required to
          connect your host.
        </p>
        {rotated && (
          <p>
            The old token no longer works. Update CONNECTOR_TOKEN in your host's
            connector configuration, then recreate the connector to reconnect.
          </p>
        )}
        <Field className="mt-3">
          <FieldLabel>Connector token</FieldLabel>
          <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
            <Input
              ref={input}
              value={token}
              readOnly
              spellCheck={false}
              aria-describedby={descriptionId}
              aria-label="Connector token"
              className="min-w-0 flex-1 cursor-copy font-mono"
              onClick={(event) => {
                void copy(event.currentTarget, event.detail > 0)
              }}
            />
            <Button
              type="button"
              variant="primary"
              onClick={(event) =>
                void copy(event.currentTarget, event.detail > 0)
              }
            >
              {copied ? (
                <Check data-icon="inline-start" aria-hidden="true" />
              ) : (
                <Copy data-icon="inline-start" aria-hidden="true" />
              )}
              {copied ? 'Copied' : 'Copy token'}
            </Button>
          </div>
        </Field>
        {organization?.api_url && (
          <Field className="mt-3">
            <FieldLabel>Connector API URL</FieldLabel>
            <Input value={organization.api_url} readOnly />
            <p>
              Set API_URL to this organization-specific address on your host.
            </p>
          </Field>
        )}
        {organization?.api_url && !rotated && (
          <Field className="mt-3">
            <FieldLabel>Run this on the new server</FieldLabel>
            <Textarea
              readOnly
              rows={5}
              spellCheck={false}
              className="font-mono text-xs"
              value={connectorSetup(
                organization.api_url,
                token,
                location.origin,
                release,
              )}
              onFocus={(event) => event.currentTarget.select()}
            />
            <p>
              Run it as root, in a shell of Linux with Docker Engine and Docker
              Compose 2.23.1 or newer. It appears here as soon as it connects.
            </p>
          </Field>
        )}
        <p role="status">{status}</p>
        <Button type="button" variant="ghost" onClick={onDismiss}>
          <X data-icon="inline-start" aria-hidden="true" />
          Dismiss token
        </Button>
      </AlertDescription>
    </Alert>
  )
}
