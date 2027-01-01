/** Opens databases on a port of this server, each through its own container. */
import { createHash } from 'node:crypto'
import { hostname } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import {
  publicDatabasesSchema,
  type PublicDatabase,
} from '@kloud/protocol/forwarding'
import {
  databaseContainer,
  databaseEngines,
  type DatabaseEngine,
} from '@kloud/protocol/databases'
import type { ConnectorConfig } from './config.js'
import { dockerTools } from './mesh.js'

export interface PublicReport {
  id: string
  generation: string
  error: string | null
}
const label = 'kloud.database-public'

export async function openDatabases(
  config: ConnectorConfig,
  signal: AbortSignal,
  databases: PublicDatabase[],
): Promise<PublicReport[]> {
  const { find, call, run } = dockerTools(config, config.deploymentsDir, signal)
  const image =
    process.env.MESH_IMAGE ||
    (await find(`/containers/${hostname()}/json`))?.Image
  const filters = encodeURIComponent(JSON.stringify({ label: [label] }))
  const running: any[] = await call(
    'GET',
    `/containers/json?all=true&filters=${filters}`,
  )
  // Closed first, so a port that moves to another database is free.
  for (const container of running)
    if (!databases.some((item) => item.id === container.Labels[label]))
      await run(['rm', '--force', container.Id])
  const reports: PublicReport[] = []
  for (const item of databases) {
    const name = `kloud-postgres-public-${item.id}`
    const kind = (item.engine ?? 'postgres') as DatabaseEngine
    const target = databaseContainer(kind, item.id)
    let error: string | null = null
    try {
      const port = databaseEngines[kind]?.port
      if (!port) throw new Error('Update the connector on this server first')
      if (!image) throw new Error('This needs the packaged connector image')
      const network = `kloud-db-${item.network ?? item.project}`
      const database = await find(`/containers/${target}/json`)
      if (
        !database ||
        database.Config.Labels?.['kloud.database'] !== item.id ||
        database.Config.Labels?.['kloud.project'] !== item.project ||
        !database.NetworkSettings.Networks?.[network]
      )
        throw new Error('The database is not on this server')
      const version = createHash('sha256')
        .update(JSON.stringify([image, network, item.port, port, item.sources]))
        .digest('hex')
      const current = await find(`/containers/${name}/json`)
      if (current && current.Config.Labels?.[label] !== item.id)
        throw new Error(`Container name ${name} is already in use`)
      if (
        current?.Config.Labels['kloud.version'] !== version ||
        !current.State.Running
      ) {
        if (current) await run(['rm', '--force', name])
        try {
          await run([
            'run',
            '--detach',
            '--init',
            '--name',
            name,
            '--network',
            network,
            '--publish',
            `${item.port}:${port}`,
            '--restart',
            'unless-stopped',
            '--user',
            '1000:1000',
            '--cap-drop',
            'ALL',
            '--security-opt',
            'no-new-privileges',
            '--read-only',
            '--memory',
            '128m',
            '--pids-limit',
            '64',
            '--no-healthcheck',
            '--label',
            'kloud.internal=true',
            '--label',
            `${label}=${item.id}`,
            '--label',
            `kloud.version=${version}`,
            '--env',
            `DATABASE_PUBLIC=${JSON.stringify({ target, port, sources: item.sources })}`,
            image,
            'node',
            'apps/connector/dist/database-public-node.js',
          ])
        } catch (failure) {
          // Docker keeps a container whose port it could not open.
          await run(['rm', '--force', name]).catch(() => {})
          throw failure
        }
      }
    } catch (failure) {
      const message = (failure as Error).message
      error = /already (?:allocated|in use)/.test(message)
        ? `Port ${item.port} is already used on this server`
        : message.slice(0, 500)
    }
    reports.push({ id: item.id, generation: item.generation, error })
  }
  return reports
}

export async function publicDatabases(
  config: ConnectorConfig,
  signal: AbortSignal,
  sync: (reports: PublicReport[]) => Promise<unknown>,
) {
  let reports: PublicReport[] = []
  while (!signal.aborted) {
    try {
      const { databases } = publicDatabasesSchema.parse(await sync(reports))
      reports = await openDatabases(config, signal, databases)
    } catch {
      // The API may be older or away. What is open stays as it is.
      reports = []
    }
    await delay(5000, undefined, { signal }).catch(() => {})
  }
}
