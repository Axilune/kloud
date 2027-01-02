/** Runs the Cloudflare client for the routes this server serves. */
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  cloudflareStateSchema,
  type CloudflareReport,
  type CloudflareState,
} from '@kloud/protocol/cloudflare'
import type { ConnectorConfig } from './config.js'
import type {
  CloudflareDesired,
  CloudflareNodeStatus,
} from './cloudflare-node.js'
import { dockerTools, locate } from './mesh.js'
import { nextRound } from './handover.js'
import { hostPath, reachHost } from './host-reach.js'

const nodeName = 'kloud-cloudflare'
const hostName = 'kloud-cloudflare-host'
const label = 'kloud.cloudflare'
const clientImage =
  process.env.CLOUDFLARED_IMAGE || 'cloudflare/cloudflared:2026.12.2'
const clientName = (id: string) => `kloud-cloudflared-${id.slice(0, 8)}`
/** Stable, so adding a tunnel never restarts the others. */
export const metricsPort = (id: string) =>
  20000 + (parseInt(id.slice(0, 8), 16) % 9000)
const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex')

export async function cloudflareWorker(
  config: ConnectorConfig,
  signal: AbortSignal,
) {
  const root = resolve(config.deploymentsDir, 'cloudflare')
  const docker = dockerTools(config, root, signal)
  const { call, find, run, attach } = docker
  const save = async (file: string, content: string, mode: number) => {
    const path = join(root, file)
    if ((await readFile(path, 'utf8').catch(() => null)) === content) return
    await writeFile(`${path}.new`, content, { mode })
    await rename(`${path}.new`, path)
  }
  /** Start a container of ours, replacing it only when its settings changed. */
  async function ensure(name: string, args: string[], command: string[]) {
    const spec = digest([args, command])
    const current = await find(`/containers/${name}/json`)
    if (current && current.Config.Labels?.[label] !== 'true')
      throw new Error(`Container name ${name} is already in use`)
    if (current?.Config.Labels['kloud.cloudflare.spec'] === spec) {
      if (!current.State.Running)
        await call('POST', `/containers/${name}/start`)
      return current
    }
    if (current) await run(['rm', '--force', name])
    await run([
      'run',
      '--detach',
      '--name',
      name,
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
      `${label}=true`,
      '--label',
      `kloud.cloudflare.spec=${spec}`,
      ...args,
      ...command,
    ])
    return find(`/containers/${name}/json`)
  }
  async function removeExcept(names: string[]) {
    const filters = JSON.stringify({ label: [`${label}=true`] })
    const ours = (await call(
      'GET',
      `/containers/json?all=true&filters=${encodeURIComponent(filters)}`,
    )) as { Id: string; Names: string[] }[]
    for (const item of ours)
      if (!names.includes(item.Names[0]!.slice(1)))
        await run(['rm', '--force', item.Id])
  }
  async function apply(state: CloudflareState): Promise<CloudflareReport> {
    if (!state.forwards.length) {
      await removeExcept([])
      await reachHost(docker, hostName, root, [])
      await rm(root, { recursive: true, force: true })
      return empty()
    }
    await mkdir(root, { recursive: true, mode: 0o700 })
    const self = await find(`/containers/${hostname()}/json`)
    const image = process.env.MESH_IMAGE || self?.Image
    if (!image)
      throw new Error(
        'Cloudflare Tunnels need the packaged connector image on this server',
      )
    if (!(await find(`/networks/${nodeName}`)))
      await run([
        'network',
        'create',
        '--label',
        'kloud.internal=true',
        nodeName,
      ])
    let node = await ensure(
      nodeName,
      [
        '--init',
        '--network',
        nodeName,
        '--mount',
        `type=bind,source=${root},target=/etc/kloud-cloudflare`,
      ],
      [image, 'node', 'apps/connector/dist/cloudflare-node.js'],
    )
    const failed: Record<string, string> = {}
    const onServer = new Map<string, number>()
    const ports: CloudflareDesired['ports'] = []
    for (const item of state.forwards)
      try {
        const found = await locate(item, node, {
          name: nodeName,
          find,
          attach,
        })
        if (found.joined) node = await find(`/containers/${nodeName}/json`)
        if (found.server) onServer.set(item.key, item.target_port)
        ports.push({
          key: item.key,
          protocol: 'tcp',
          port: item.port,
          mesh_port: item.target_port,
          host: found.server
            ? hostPath('/etc/kloud-cloudflare', item.target_port)
            : found.host,
          proxy_protocol: false,
          sources: [],
        })
      } catch (error) {
        failed[item.key] = (error as Error).message.slice(0, 300)
      }
    const reached = await reachHost(docker, hostName, root, [
      ...onServer.values(),
    ])
    for (const [key, port] of onServer)
      if (reached[port]) failed[key] = reached[port]
    await save(
      'desired.json',
      JSON.stringify({
        desired: state.desired,
        ports,
        tunnels: state.tunnels.map(({ id }) => ({
          id,
          metrics: metricsPort(id),
        })),
      } satisfies CloudflareDesired),
      0o600,
    )
    if (state.tunnels.length && !(await find(`/images/${clientImage}/json`)))
      await run(['pull', '--quiet', clientImage], 300000)
    for (const { id, token } of state.tunnels) {
      await mkdir(join(root, id), { recursive: true, mode: 0o700 })
      await save(join(id, 'token'), token, 0o600)
      await ensure(
        clientName(id),
        [
          // Joins the container above, whose ports are closed to everyone else.
          '--network',
          `container:${node.Id}`,
          '--mount',
          `type=bind,source=${join(root, id)},target=/run/kloud,readonly`,
          // Restart it when the token changes, without revealing the token.
          '--label',
          `kloud.cloudflare.token=${digest(token)}`,
        ],
        [
          clientImage,
          'tunnel',
          '--no-autoupdate',
          '--metrics',
          `127.0.0.1:${metricsPort(id)}`,
          'run',
          '--token-file',
          '/run/kloud/token',
        ],
      )
    }
    await removeExcept([
      nodeName,
      ...state.tunnels.map(({ id }) => clientName(id)),
    ])
    const status = await readFile(join(root, 'status.json'), 'utf8')
      .then((text) => JSON.parse(text) as CloudflareNodeStatus)
      .catch(() => undefined)
    return {
      applied: status?.desired ?? null,
      error: null,
      services: { ...status?.services, ...failed },
      tunnels: status?.tunnels ?? {},
    }
  }

  let report = empty(),
    logged = ''
  while (!signal.aborted) {
    try {
      const response = await fetch(
        new URL('connectors/cloudflare/sync', config.apiUrl),
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${config.token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(report),
          signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        },
      )
      // An API from before this feature answers 404. Keep what is running.
      if (!response.ok && response.status !== 404)
        throw new Error(`The API answered ${response.status}`)
      if (response.ok)
        report = await apply(cloudflareStateSchema.parse(await response.json()))
    } catch (error) {
      if (!signal.aborted)
        report = {
          ...report,
          error:
            error instanceof Error
              ? error.message.slice(0, 500)
              : 'Cloudflare Tunnel could not be updated',
        }
    }
    if (report.error && report.error !== logged)
      console.error('Cloudflare Tunnel:', report.error)
    logged = report.error ?? ''
    await nextRound('cloudflare', 3000, signal)
  }
}
const empty = (): CloudflareReport => ({
  applied: null,
  error: null,
  services: {},
  tunnels: {},
})
