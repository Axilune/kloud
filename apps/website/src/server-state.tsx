import type { Connector } from './api'
import { StateMark, type State } from './components/state-mark'
import { tight, type ServerNow } from './server-usage'

export function serverState(
  server: Connector,
  now?: ServerNow | null,
): { state: State; label: string } {
  if (!server.seen) return { state: 'new', label: 'Waiting for it' }
  if (server.stale) return { state: 'unreachable', label: 'Offline' }
  if (now && tight(now.disk ?? 0, now.disk_total))
    return { state: 'warning', label: 'Storage is filling up' }
  if (now && tight(now.memory ?? 0, now.memory_total))
    return { state: 'warning', label: 'Memory is filling up' }
  return { state: 'running', label: 'Connected' }
}
export function ServerState(props: {
  server: Connector
  now?: ServerNow | null
}) {
  return <StateMark {...serverState(props.server, props.now)} />
}
/** Builds made from the source say so in a way that people understand. */
export const connectorVersion = (version: string) =>
  version.replace(/-source$/, ', built from source')
