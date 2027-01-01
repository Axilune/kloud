import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join, resolve } from 'node:path'
import { gateName, type Gate } from '@kloud/protocol/gate'
import type { ConnectorConfig } from './config.js'
import { dockerTools } from './mesh.js'

/**
 * Keeps the container that checks logins running, and returns its address. It
 * runs on its own, so that logins go on working while the connector restarts.
 */
export async function runGate(
  config: ConnectorConfig,
  signal: AbortSignal,
  gates: Map<string, Gate>,
): Promise<string | undefined> {
  const root = resolve(config.deploymentsDir, 'gate')
  const { call, find, run } = dockerTools(config, config.deploymentsDir, signal)
  const look = () => find(`/containers/${gateName}/json`)
  let current = await look()
  if (current && current.Config.Labels?.['kloud.gate'] !== 'true')
    throw new Error(`Container name ${gateName} is already in use`)
  if (!gates.size) {
    if (current) {
      await run(['rm', '--force', gateName])
      await rm(root, { recursive: true, force: true })
    }
    return
  }
  await mkdir(root, { recursive: true, mode: 0o700 })
  const wanted = JSON.stringify(
    Object.fromEntries([...gates].sort(([a], [b]) => a.localeCompare(b))),
  )
  const file = join(root, 'gates.json')
  if ((await readFile(file, 'utf8').catch(() => '')) !== wanted) {
    await writeFile(join(root, 'gates.new'), wanted, { mode: 0o600 })
    await rename(join(root, 'gates.new'), file)
  }
  const image =
    process.env.MESH_IMAGE ||
    (await find(`/containers/${hostname()}/json`))?.Image
  if (!image) throw new Error('A login needs the packaged connector image')
  const spec = createHash('sha256')
    .update(JSON.stringify([image, root]))
    .digest('hex')
  if (current && current.Config.Labels['kloud.gate.spec'] !== spec) {
    await run(['rm', '--force', gateName])
    current = undefined
  }
  if (!current) {
    if (!(await find(`/networks/${gateName}`)))
      await run([
        'network',
        'create',
        '--internal',
        '--label',
        'kloud.internal=true',
        gateName,
      ])
    await run([
      'run',
      '--detach',
      '--init',
      '--name',
      gateName,
      '--network',
      gateName,
      '--restart',
      'unless-stopped',
      '--user',
      '0:0',
      '--cap-drop',
      'ALL',
      // The connector may run as another user and owns the shared folder.
      '--cap-add',
      'DAC_OVERRIDE',
      '--security-opt',
      'no-new-privileges',
      '--read-only',
      '--memory',
      '512m',
      '--pids-limit',
      '64',
      '--no-healthcheck',
      '--label',
      'kloud.internal=true',
      '--label',
      'kloud.gate=true',
      '--label',
      `kloud.gate.spec=${spec}`,
      '--mount',
      `type=bind,source=${root},target=/etc/kloud-gate,readonly`,
      image,
      'node',
      'apps/connector/dist/gate-node.js',
      '/etc/kloud-gate/gates.json',
    ])
  } else if (!current.State.Running)
    await call('POST', `/containers/${gateName}/start`)
  const address = (await look())?.NetworkSettings.Networks?.[gateName]
    ?.IPAddress
  if (!address) throw new Error('The login did not start')
  return address
}
