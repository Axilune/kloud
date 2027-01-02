import {
  createHash,
  generateKeyPairSync,
  createPublicKey,
  createPrivateKey,
} from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  meshName,
  meshPort,
  meshStateSchema,
  type MeshPeer,
  type MeshPublish,
  type MeshReport,
  type MeshServe,
} from '@kloud/protocol/mesh'
import type { ConnectorConfig } from './config.js'
import type { PortsDesired, PortsStatus } from './ports-node.js'
import { dockerHost, engine, runCommand } from './deployment-process.js'
import { MeshKemAgreement } from './mesh-kem.js'
import { nextRound, routeNetwork } from './handover.js'
import { hostPath, reachHost } from './host-reach.js'

/** Written by the connector and applied by the network container. */
export interface MeshDesired {
  desired: string
  address: string
  // Address of the network container that local containers connect to.
  local: string
  peers: MeshPeer[]
  forwards: {
    key: string
    bind: 'mesh' | 'local'
    protocol: 'tcp' | 'udp'
    /** Servers that may use it. Without this, everyone in the network. */
    sources?: string[]
    port: number
    host: string
    target_port: number
  }[]
}
export interface MeshStatus {
  desired: string
  error: string | null
  handshakes: Record<string, number>
  services: Record<string, string>
}

// DER wrappers around the raw 32 byte keys that WireGuard uses.
const privatePrefix = Buffer.from('302e020100300506032b656e04220420', 'hex')
export function publicKey(privateKey: string) {
  return createPublicKey(
    createPrivateKey({
      key: Buffer.concat([privatePrefix, Buffer.from(privateKey, 'base64')]),
      format: 'der',
      type: 'pkcs8',
    }),
  )
    .export({ format: 'der', type: 'spki' })
    .subarray(-32)
    .toString('base64')
}
async function loadKey(root: string) {
  const path = join(root, 'private.key')
  try {
    return (await readFile(path, 'utf8')).trim()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const key = generateKeyPairSync('x25519')
    .privateKey.export({ format: 'der', type: 'pkcs8' })
    .subarray(-32)
    .toString('base64')
  await writeFile(path, key, { mode: 0o600, flag: 'wx' })
  return key
}

export function dockerTools(
  config: ConnectorConfig,
  root: string,
  signal: AbortSignal,
) {
  const docker = ['--host', dockerHost(config.dockerSocket)]
  const call = (method: string, path: string, body?: unknown) =>
    engine(config.dockerSocket, method, path, body)
  const find = async (path: string) => {
    try {
      return await call('GET', path)
    } catch (error) {
      if (missing(error)) return undefined
      throw error
    }
  }
  const run = async (args: string[], timeout = 60000) => {
    let output = ''
    try {
      return await runCommand(
        'docker',
        [...docker, ...args],
        root,
        AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
        (text) => {
          output = (output + text).slice(-2000)
        },
      )
    } catch {
      throw new Error(output.trim().slice(-400) || 'Docker command failed')
    }
  }
  const attach = async (network: string, container: string) => {
    try {
      await call('POST', `/networks/${encodeURIComponent(network)}/connect`, {
        Container: container,
      })
    } catch (error) {
      if (!(error instanceof Error && /already exists/.test(error.message)))
        throw error
    }
  }
  return { call, find, run, attach }
}
/** The server itself, as containers on this network see it. */
const gateway = (current: any, network: string): string => {
  const value = current.NetworkSettings.Networks[network].Gateway
  if (!value) throw new Error('The address of this server is unknown')
  return value
}
/**
 * Address of the thing a rule forwards to. The forwarding container joins its
 * Docker network, so the target itself is never changed.
 */
export async function locate(
  item: MeshServe,
  current: any,
  docker: {
    name: string
    find: (path: string) => Promise<any>
    attach: (network: string, container: string) => Promise<void>
  },
): Promise<{ host: string; joined: boolean; server?: boolean }> {
  if (item.gateway)
    return { host: gateway(current, docker.name), joined: false, server: true }
  let name = item.container
  if (item.dashboard) {
    const filters = JSON.stringify({ label: ['kloud.dashboard=true'] })
    const found = await docker.find(
      `/containers/json?filters=${encodeURIComponent(filters)}`,
    )
    if (found?.length !== 1)
      throw new Error(
        found?.length
          ? 'More than one Kloud dashboard runs on this server'
          : 'The Kloud dashboard does not run on this server',
      )
    name = found[0].Id as string
  }
  if (!name) return { host: item.host!, joined: false }
  const target = await docker.find(
    `/containers/${encodeURIComponent(name)}/json`,
  )
  const labels = target?.Config.Labels ?? {}
  if (!target?.State.Running)
    throw new Error(`Container ${name} is not running`)
  if (
    (labels['kloud.internal'] === 'true' && !item.dashboard) ||
    (item.service &&
      (labels['kloud.project'] !== item.project ||
        labels['kloud.application'] !== item.service))
  )
    throw new Error(`Container ${name} may not be shared`)
  // It has no address of its own and answers on the server's.
  if (target.HostConfig.NetworkMode === 'host' && !item.service)
    return { host: gateway(current, docker.name), joined: false, server: true }
  const networks = target.NetworkSettings.Networks ?? {}
  const network = routeNetwork(target, item.network)
  const host = network && networks[network]?.IPAddress
  if (!network || !host)
    throw new Error(`Container ${name} is not on the selected network`)
  const joined = !current.NetworkSettings.Networks?.[network]
  if (joined) await docker.attach(network, docker.name)
  return { host, joined }
}

const portsName = 'kloud-ports'
const hostName = 'kloud-mesh-host'
const missing = (error: unknown) =>
  error instanceof Error && /failed \(404\):/.test(error.message)

export async function meshWorker(config: ConnectorConfig, signal: AbortSignal) {
  const root = resolve(config.deploymentsDir, 'mesh')
  const docker = dockerTools(config, root, signal)
  const { call, find, run, attach } = docker
  async function container() {
    const found = await find(`/containers/${meshName}/json`)
    if (found && found.Config.Labels?.['kloud.mesh'] !== 'true')
      throw new Error(`Container name ${meshName} is already in use`)
    return found
  }
  async function start(listenPort: number | null) {
    const self = await find(`/containers/${hostname()}/json`)
    const image = process.env.MESH_IMAGE || self?.Image
    if (!image)
      throw new Error('The private network needs the packaged connector image')
    const spec = createHash('sha256')
      .update(JSON.stringify([image, listenPort, root]))
      .digest('hex')
    if (!(await find(`/networks/${meshName}`)))
      await run([
        'network',
        'create',
        '--label',
        'kloud.internal=true',
        meshName,
      ])
    let current = await container()
    if (current && current.Config.Labels['kloud.mesh.spec'] !== spec) {
      await run(['rm', '--force', meshName])
      current = undefined
    }
    if (!current) {
      await run([
        'run',
        '--detach',
        '--init',
        '--name',
        meshName,
        '--network',
        meshName,
        '--restart',
        'unless-stopped',
        '--user',
        '0:0',
        '--cap-drop',
        'ALL',
        '--cap-add',
        'NET_ADMIN',
        // The connector may run as another user and owns the shared folder.
        '--cap-add',
        'DAC_OVERRIDE',
        '--security-opt',
        'no-new-privileges',
        '--sysctl',
        'net.ipv4.ip_forward=1',
        '--no-healthcheck',
        '--label',
        'kloud.internal=true',
        '--label',
        'kloud.mesh=true',
        '--label',
        `kloud.mesh.spec=${spec}`,
        '--mount',
        `type=bind,source=${root},target=/etc/kloud-mesh`,
        // Behind NAT this server only dials out, so nothing is published.
        ...(listenPort ? ['--publish', `${listenPort}:${meshPort}/udp`] : []),
        image,
        'node',
        'apps/connector/dist/mesh-node.js',
      ])
      current = await container()
    } else if (!current.State.Running)
      await call('POST', `/containers/${meshName}/start`)
    // Backups are sent by the connector itself, so it needs the network too.
    if (self && !self.NetworkSettings.Networks?.[meshName])
      await attach(meshName, self.Id)
    return (await container())!
  }

  // A separate container on the host network: opening another port must not
  // interrupt the tunnel or connections on the ports already open.
  const portsRoot = resolve(config.deploymentsDir, 'ports')
  async function publish(ports: MeshPublish[], address: string) {
    const current = await find(`/containers/${portsName}/json`)
    if (current && current.Config.Labels?.['kloud.ports'] !== 'true')
      throw new Error(`Container name ${portsName} is already in use`)
    if (!ports.length) {
      if (current) await run(['rm', '--force', portsName])
      await rm(portsRoot, { recursive: true, force: true })
      return {}
    }
    await mkdir(portsRoot, { recursive: true, mode: 0o755 })
    const desired = JSON.stringify({ address, ports } satisfies PortsDesired)
    const path = join(portsRoot, 'desired.json')
    if ((await readFile(path, 'utf8').catch(() => '')) !== desired) {
      await writeFile(join(portsRoot, 'desired.new'), desired, { mode: 0o644 })
      await rename(join(portsRoot, 'desired.new'), path)
    }
    const self = await find(`/containers/${hostname()}/json`)
    const image = process.env.MESH_IMAGE || self?.Image
    const spec = createHash('sha256')
      .update(JSON.stringify([image, portsRoot]))
      .digest('hex')
    const same = current?.Config.Labels['kloud.ports.spec'] === spec
    if (same && !current.State.Running)
      await call('POST', `/containers/${portsName}/start`)
    if (!same) {
      if (current) await run(['rm', '--force', portsName])
      await rm(join(portsRoot, 'status.json'), { force: true })
      await run([
        'run',
        '--detach',
        '--init',
        '--name',
        portsName,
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
        'kloud.ports=true',
        '--label',
        `kloud.ports.spec=${spec}`,
        '--mount',
        `type=bind,source=${portsRoot},target=/etc/kloud-ports`,
        image,
        'node',
        'apps/connector/dist/ports-node.js',
      ])
    }
    const status = await readFile(join(portsRoot, 'status.json'), 'utf8')
      .then((text) => JSON.parse(text) as PortsStatus)
      .catch((): PortsStatus => ({}))
    // A port that was just added has no entry until the container reports it.
    return Object.fromEntries(
      ports.flatMap(({ key }) => (key in status ? [[key, status[key]!]] : [])),
    )
  }

  await mkdir(root, { recursive: true, mode: 0o700 })
  const key = await loadKey(root)
  const report: MeshReport = {
    public_key: publicKey(key),
    applied: null,
    error: null,
    handshakes: {},
    services: {},
    ports: {},
  }
  const agreement = await MeshKemAgreement.load(root, report.public_key)
  let written = '',
    logged = ''
  while (!signal.aborted) {
    try {
      const response = await fetch(
        new URL('connectors/mesh/sync', config.apiUrl),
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
      if (response.ok) {
        const state = meshStateSchema.parse(await response.json())
        report.error = null
        // An API from before this feature refuses the extra field.
        const peers = await agreement.apply(state.peers)
        if (state.post_quantum) report.kem = agreement.report()
        else delete report.kem
        if (!state.node) {
          if (await container()) await run(['rm', '--force', meshName])
          await publish([], '')
          await reachHost(docker, hostName, root, [])
          await rm(join(root, 'desired.json'), { force: true })
          written = ''
          Object.assign(report, {
            applied: null,
            handshakes: {},
            services: {},
            ports: {},
          })
        } else {
          let current = await start(state.node.listen_port)
          const failed: Record<string, string> = {}
          const onServer = new Map<string, number>()
          const forwards: MeshDesired['forwards'] = state.listen.map(
            ({ port, address, protocol = 'tcp' }) => ({
              key: `use-${port}`,
              protocol,
              bind: 'local',
              port,
              host: address,
              target_port: port,
            }),
          )
          for (const item of state.serve)
            try {
              const found = await locate(item, current, {
                name: meshName,
                find,
                attach,
              })
              if (found.joined) current = (await container())!
              // Node has no datagram sockets in files, so UDP goes there directly.
              if (found.server && item.protocol !== 'udp') {
                found.host = hostPath('/etc/kloud-mesh', item.target_port)
                onServer.set(item.key, item.target_port)
              }
              for (const bind of item.local
                ? (['mesh', 'local'] as const)
                : (['mesh'] as const))
                forwards.push({
                  key: item.key,
                  bind,
                  protocol: item.protocol ?? 'tcp',
                  ...(bind === 'mesh' && item.sources
                    ? { sources: item.sources }
                    : {}),
                  port: item.port,
                  host: found.host,
                  target_port: item.target_port,
                })
            } catch (error) {
              failed[item.key] = (error as Error).message.slice(0, 300)
            }
          const reached = await reachHost(docker, hostName, root, [
            ...onServer.values(),
          ])
          for (const [key, port] of onServer)
            if (reached[port]) failed[key] = reached[port]
          const desired = JSON.stringify({
            desired: state.desired,
            address: state.node.address,
            local: current.NetworkSettings.Networks[meshName].IPAddress,
            peers,
            forwards,
          } satisfies MeshDesired)
          if (desired !== written) {
            await writeFile(join(root, 'desired.new'), desired, { mode: 0o600 })
            await rename(join(root, 'desired.new'), join(root, 'desired.json'))
            written = desired
          }
          const status = await readFile(join(root, 'status.json'), 'utf8')
            .then((text) => JSON.parse(text) as MeshStatus)
            .catch(() => undefined)
          report.handshakes = status?.handshakes ?? {}
          report.services = { ...status?.services, ...failed }
          report.error = status?.error ?? null
          report.applied = status?.desired || null
          report.ports = await publish(
            state.publish,
            current.NetworkSettings.Networks[meshName].IPAddress,
          )
        }
      }
    } catch (error) {
      if (!signal.aborted)
        report.error =
          error instanceof Error
            ? error.message.slice(0, 500)
            : 'Private network reconciliation failed'
    }
    if (report.error && report.error !== logged)
      console.error('Private network:', report.error)
    logged = report.error ?? ''
    await nextRound('mesh', 3000, signal)
  }
}
