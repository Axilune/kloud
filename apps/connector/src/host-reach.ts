/** Keeps the container that reaches programs running directly on the server. */
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'
import type { dockerTools } from './mesh.js'
import { hostSocket, type HostStatus } from './host-node.js'

/** Inside the folder that the forwarding container already has. */
const folder = 'host'
export const hostPath = (mounted: string, port: number) =>
  `${mounted}/${folder}/${hostSocket(port)}`

export async function reachHost(
  { find, run, call }: ReturnType<typeof dockerTools>,
  name: string,
  root: string,
  wanted: number[],
): Promise<HostStatus> {
  const own = join(root, folder)
  const ports = [...new Set(wanted)].sort((a, b) => a - b)
  const current = await find(`/containers/${name}/json`)
  if (current && current.Config.Labels?.['kloud.host'] !== 'true')
    throw new Error(`Container name ${name} is already in use`)
  if (!ports.length) {
    if (current) await run(['rm', '--force', name])
    await rm(own, { recursive: true, force: true })
    return {}
  }
  await mkdir(own, { recursive: true, mode: 0o755 })
  const desired = JSON.stringify(ports)
  const path = join(own, 'desired.json')
  if ((await readFile(path, 'utf8').catch(() => '')) !== desired) {
    await writeFile(join(own, 'desired.new'), desired, { mode: 0o644 })
    await rename(join(own, 'desired.new'), path)
  }
  const image =
    process.env.MESH_IMAGE ||
    (await find(`/containers/${hostname()}/json`))?.Image
  if (!image)
    throw new Error(
      'Programs on this server need the packaged connector image to be reached',
    )
  const spec = createHash('sha256')
    .update(JSON.stringify([image, own]))
    .digest('hex')
  const same = current?.Config.Labels['kloud.host.spec'] === spec
  if (same && !current.State.Running)
    await call('POST', `/containers/${name}/start`)
  if (!same) {
    if (current) await run(['rm', '--force', name])
    await rm(join(own, 'status.json'), { force: true })
    await run([
      'run',
      '--detach',
      '--init',
      '--name',
      name,
      '--network',
      'host',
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
      '--no-healthcheck',
      '--label',
      'kloud.internal=true',
      '--label',
      'kloud.host=true',
      '--label',
      `kloud.host.spec=${spec}`,
      '--mount',
      `type=bind,source=${own},target=/etc/kloud-host`,
      image,
      'node',
      'apps/connector/dist/host-node.js',
    ])
  }
  return readFile(join(own, 'status.json'), 'utf8')
    .then((text) => JSON.parse(text) as HostStatus)
    .catch(() => ({}))
}
