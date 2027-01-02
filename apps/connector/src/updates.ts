import { execFile } from 'node:child_process'
import { basename, isAbsolute } from 'node:path'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import {
  connectorUpdateSchema,
  type ConnectorStatus,
} from '@kloud/protocol/connector'
import { isNewer, isRelease } from '@kloud/protocol/version'
import { holdWork, releaseWork } from './activity.js'

export function updateConfig(env: NodeJS.ProcessEnv = process.env) {
  const command = env.CONNECTOR_UPDATE_COMMAND || undefined
  if (command && (!isAbsolute(command) || command.includes('\0')))
    throw new Error(
      'CONNECTOR_UPDATE_COMMAND must be an absolute executable path',
    )
  const interval = Number(env.CONNECTOR_UPDATE_INTERVAL_MS ?? 900000)
  if (!Number.isInteger(interval) || interval < 60000 || interval > 86400000)
    throw new Error(
      'CONNECTOR_UPDATE_INTERVAL_MS must be between 60000 and 86400000',
    )
  if (env.CONNECTOR_AUTO_UPDATE === 'true' && !command)
    throw new Error('Automatic updates require CONNECTOR_UPDATE_COMMAND')
  return {
    command,
    enabled: !!command && env.CONNECTOR_AUTO_UPDATE !== 'false',
    interval,
  }
}

export function runningVersion(env: NodeJS.ProcessEnv = process.env) {
  const declared = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  ).version
  const revision = env.CONNECTOR_REVISION ?? env.GIT_COMMIT ?? 'unknown'
  return {
    // Only an image of a release carries its number.
    version: (env.CONNECTOR_VERSION || `${declared}-source`)
      .replace(/^v(?=\d)/, '')
      .slice(0, 100),
    revision: /^[a-f0-9]{7,64}$/.test(revision) ? revision : 'unknown',
  }
}

/** Something that a person can read, without anything secret in it. */
class Reason extends Error {}
/** Why the script that comes with the connector stopped, in its own words. */
export function updateReason(
  error: { code?: unknown },
  stderr: string,
  ours: boolean,
) {
  if (error.code === 'ENOENT')
    return 'This connector has no update script. Update it by hand once.'
  // Another command may print anything, also secrets.
  const line = ours ? stderr.trim().split('\n').at(-1)!.trim() : ''
  return line
    ? `The update did not start: ${line}`.slice(0, 200)
    : 'The update command failed. Its log on the server says why.'
}

function run(
  command: string,
  signal: AbortSignal,
  args: string[],
): Promise<string> {
  return new Promise((resolve, reject) => {
    // Only a locally configured executable can run. Dashboard operations never
    // supply command text, repository URLs, images, or environment. The only
    // thing they choose is the release number, and the command checks it too.
    execFile(
      command,
      args,
      { signal, timeout: 10 * 60000, maxBuffer: 65536 },
      (error, output, stderr) => {
        if (error)
          reject(new Reason(updateReason(error, stderr, isOurs(command))))
        else resolve(output.trim())
      },
    )
  })
}

const isOurs = (command: string) => basename(command) === 'kloud-update.sh'

export function connectorUpdater(
  signal: AbortSignal,
  config = updateConfig(),
  execute = run,
  release = runningVersion(),
) {
  const status: ConnectorStatus = {
    type: 'connector-status',
    ...release,
    started_at: new Date().toISOString(),
    updater: {
      configured: !!config.command,
      enabled: config.enabled,
      state: 'idle',
      checked_at: null,
      completed_at: null,
      error: null,
    },
  }
  let active: Promise<void> | undefined
  let target: string | undefined
  // The script that comes with the connector can say how an update went.
  const reports = !!config.command && isOurs(config.command)
  let refused: string | undefined
  /** Reads how the last update went, which another container carried out. */
  async function outcome() {
    const [version, state, ...text] = (
      await execute(config.command!, signal, ['status'])
    ).split(' ')
    if (state === 'back' || state === 'failed') {
      // Trying the same one again every few minutes would only cause restarts.
      refused = version
      status.updater.state = 'failed'
      status.updater.error = `Version ${version}: ${text.join(' ')}`.slice(
        0,
        200,
      )
    }
    return state
  }
  async function update() {
    const wanted = target
    if (
      wanted &&
      isRelease(release.version) &&
      !isNewer(wanted, release.version)
    )
      return
    if (!(await holdWork(signal)))
      throw new Reason('The server was busy for too long')
    try {
      await execute(config.command!, signal, [
        'start',
        ...(wanted ? [wanted] : []),
      ])
      // Usually this connector is replaced before the end of it.
      if (reports)
        do await delay(2000, undefined, { signal })
        while ((await outcome()) === 'working')
    } finally {
      releaseWork()
    }
  }
  async function check() {
    if (!config.command)
      throw new Error('Updates are not configured on the connector host')
    if (signal.aborted) throw new Error('Connector is stopping')
    if (active) return
    status.updater.state = 'checking'
    status.updater.checked_at = new Date().toISOString()
    status.updater.error = null
    active = update()
      .then(() => {
        if (status.updater.state === 'failed') return
        status.updater.state = 'idle'
        status.updater.completed_at = new Date().toISOString()
      })
      .catch((error) => {
        status.updater.state = 'failed'
        status.updater.error =
          error instanceof Reason
            ? error.message
            : 'The update command failed. Its log on the server says why.'
      })
      .finally(() => {
        active = undefined
      })
    await active
  }
  const automatic = () => {
    if (status.updater.enabled && (!target || target !== refused))
      void check().catch(() => {})
  }
  if (reports) void outcome().catch(() => {})
  const timer = setInterval(automatic, config.interval)
  timer.unref()
  signal.addEventListener('abort', () => clearInterval(timer), { once: true })
  return {
    snapshot: (): ConnectorStatus => structuredClone(status),
    configure(enabled: boolean) {
      if (enabled && !config.command)
        throw new Error('Updates are not configured on the connector host')
      status.updater.enabled = enabled
    },
    /** The release that the dashboard runs. Servers follow it. */
    follow(version: unknown) {
      const next =
        typeof version === 'string' && isRelease(version) ? version : undefined
      if (next === target) return
      target = next
      if (next)
        // Not all servers in the same second.
        setTimeout(automatic, 5000 + Math.random() * 25000).unref()
    },
    execute(raw: unknown) {
      const operation = connectorUpdateSchema.parse(raw)
      if (operation.action === 'configure') this.configure(operation.enabled)
      else {
        if (!config.command)
          throw new Error('Updates are not configured on the connector host')
        // Acknowledge before the updater can restart this connector.
        setTimeout(() => void check().catch(() => {}), 250).unref()
      }
      return { accepted: true }
    },
    check,
  }
}
