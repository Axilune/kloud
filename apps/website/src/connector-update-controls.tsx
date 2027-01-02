import {
  Field,
  FieldContent,
  FieldLabel,
  FieldDescription,
} from './components/ui/field'
import { useState } from 'react'
import { api, hasConnector, type Connector, type User } from './api'
import { Button, Checkbox } from './components/ui/controls'
import { ErrorMessage } from './components'
import { connectorUpdate } from './components/connector-token'
import { useKloudVersion } from './kloud-version'
import { Commands } from './pages/add-server'
import { imageTag } from '@kloud/protocol/version'

export function ConnectorUpdateControls({
  connector,
  user,
  onSaved,
}: {
  connector: Connector
  user: User
  onSaved: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const { now } = useKloudVersion()
  const release = now ? imageTag(now) : null
  const status = connector.agent_status
  const updater = status?.updater
  const editable = hasConnector(user, 'connectors.manage', connector.id)
  const enabled = connector.auto_update ?? updater?.enabled ?? false
  async function save(action: 'check' | 'configure', enabled?: boolean) {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await api<{ pending?: boolean }>(
        `/connectors/${connector.id}/updates${action === 'check' ? '/check' : ''}`,
        action === 'check' ? 'POST' : 'PUT',
        action === 'check' ? {} : { enabled },
      )
      setMessage(
        action === 'check'
          ? 'Looking for an update. The server is offline for a moment while it restarts.'
          : result.pending
            ? 'Saved. It applies when the server is connected again.'
            : 'Saved.',
      )
      onSaved()
    } catch (error) {
      setError(
        error instanceof Error ? error.message : 'Unable to update connector',
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <section
      className="flex flex-col gap-3 border-t border-border pt-4"
      aria-label="Connector version and updates"
    >
      <h2 className="font-semibold">Version and updates</h2>
      <dl className="grid gap-3 sm:grid-cols-2">
        <div>
          <dt className="text-sm text-muted-foreground">Running version</dt>
          <dd>
            {status?.version.replace(/-source$/, ', built from source') ??
              'Not reported by this connector'}
          </dd>
        </div>
        <div>
          <dt className="text-sm text-muted-foreground">Commit</dt>
          <dd className="break-all font-mono text-sm">
            {status?.revision ?? 'Unknown'}
          </dd>
        </div>
        {status?.started_at && (
          <div>
            <dt className="text-sm text-muted-foreground">Started</dt>
            <dd>{new Date(status.started_at).toLocaleString()}</dd>
          </div>
        )}
        {updater?.checked_at && (
          <div>
            <dt className="text-sm text-muted-foreground">Last update check</dt>
            <dd>
              {new Date(updater.checked_at).toLocaleString()} ({updater.state})
            </dd>
          </div>
        )}
      </dl>
      {updater?.configured ? (
        <>
          <Field orientation="horizontal" data-disabled={!editable || busy}>
            <Checkbox
              checked={enabled}
              disabled={!editable || busy}
              onCheckedChange={(value) =>
                void save('configure', value === true)
              }
            />
            <FieldContent>
              <FieldLabel>Update by itself</FieldLabel>
              <FieldDescription>
                It installs the release that the dashboard runs, once its jobs
                are finished. If that does not start, it goes back to this one.
              </FieldDescription>
            </FieldContent>
          </Field>
          {editable && (
            <div>
              <Button
                disabled={
                  busy || connector.stale || updater.state === 'checking'
                }
                onClick={() => void save('check')}
              >
                Check for updates now
              </Button>
            </div>
          )}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          This connector has no updater, so it has to be updated on the server.
        </p>
      )}
      <ErrorMessage message={error || updater?.error || ''} />
      {editable &&
        release &&
        status &&
        (!updater?.configured || !!updater.error) && (
          <div className="flex min-w-0 flex-col gap-2">
            <p className="text-sm text-muted-foreground">
              To update it by hand, run this on the server as root. Use the
              folder of the connector if it is another one.
            </p>
            <Commands
              label="Update the connector"
              text={connectorUpdate(location.origin, release)}
            />
          </div>
        )}
      {message && <p role="status">{message}</p>}
    </section>
  )
}
