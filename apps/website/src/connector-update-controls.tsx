import { useState } from 'react'
import { imageTag } from '@kloud/protocol/version'
import { api, hasConnector, type Connector, type User } from './api'
import { ErrorMessage } from './components'
import { connectorUpdate } from './components/connector-token'
import { SettingRow } from './components/setting-row'
import { Card } from './components/ui/card'
import { Button } from './components/ui/controls'
import { useKloudVersion } from './kloud-version'
import { Facts } from './page'
import { Commands } from './pages/add-server'
import { connectorVersion } from './server-state'
import { ago } from './workspace'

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
    <Card role="region" aria-label="Connector version and updates">
      <h2>Connector</h2>
      {updater?.configured ? (
        <SettingRow
          title="Update by itself"
          detail="To the release of the dashboard, once its jobs are finished. If that does not start, it goes back to this one."
          checked={enabled}
          disabled={!editable || busy}
          onChange={(value) => void save('configure', value)}
        />
      ) : (
        <p className="text-[13px] text-muted-foreground">
          This connector has no updater, so it has to be updated on the server.
        </p>
      )}
      <Facts
        items={[
          [
            'Version',
            status
              ? connectorVersion(status.version)
              : 'Not reported by this connector',
          ],
          !!status && [
            'Commit',
            <code className="text-[12.5px]">
              {status.revision.slice(0, 12)}
            </code>,
          ],
          !!status?.started_at && ['Started', ago(status.started_at)],
          !!updater?.checked_at && [
            'Checked',
            updater.state === 'checking' ? 'Now' : ago(updater.checked_at),
          ],
          !!updater?.completed_at && ['Last update', ago(updater.completed_at)],
        ]}
      />
      {editable && updater?.configured && (
        <Button
          className="self-start"
          disabled={busy || connector.stale || updater.state === 'checking'}
          onClick={() => void save('check')}
        >
          Check for updates now
        </Button>
      )}
      <ErrorMessage message={error || updater?.error || ''} />
      {editable &&
        release &&
        status &&
        (!updater?.configured || !!updater.error) && (
          <div className="flex min-w-0 flex-col gap-2">
            <p className="text-[13px] text-muted-foreground">
              To update it by hand, run this on the server as root. Use the
              folder of the connector if it is another one.
            </p>
            <Commands
              label="Update the connector"
              text={connectorUpdate(location.origin, release)}
            />
          </div>
        )}
      {message && (
        <p role="status" className="text-[13px]">
          {message}
        </p>
      )}
    </Card>
  )
}
