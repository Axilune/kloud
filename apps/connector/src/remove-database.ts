/** Removes a database whose project is being deleted. Its volume stays. */
import type { ConnectorConfig } from './config.js'
import { engine } from './deployment-process.js'
import { dropNetwork } from './guest.js'

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
export async function removeDatabase(
  config: ConnectorConfig,
  resource: unknown,
  /** The project it belongs to now, which names its network. */
  project: unknown,
) {
  if (
    typeof resource !== 'string' ||
    !uuid.test(resource) ||
    typeof project !== 'string' ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(project)
  )
    throw new Error('Invalid database')
  const call = (method: string, path: string) =>
    engine(config.dockerSocket, method, path)
  const filters = encodeURIComponent(
    JSON.stringify({ label: [`kloud.database=${resource}`] }),
  )
  // Also one from before an update, and the old copy after a move.
  const found = await call(
    'GET',
    `/containers/json?all=true&filters=${filters}`,
  )
  for (const container of found) {
    // It may still have to write, and its volume can be kept.
    if (container.State === 'running')
      await call('POST', `/containers/${container.Id}/stop?t=20`)
    await call('DELETE', `/containers/${container.Id}?force=true`)
  }
  await dropNetwork(config, `kloud-db-${project}`)
  return { removed: found.length }
}
