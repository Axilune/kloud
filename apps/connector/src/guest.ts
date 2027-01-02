/** Limits for the containers of a shared space, whoever wrote their settings. */
import { createHash, randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { guestSchema, type Guest } from '@kloud/protocol/spaces'
import type { RuntimeConfig } from '@kloud/protocol/platform'
import type { ConnectorConfig } from './config.js'
import { dockerHost, engine, runCommand } from './deployment-process.js'
import { environmentFiles } from './environment-files.js'
import { dockerTools } from './mesh.js'
import { guestBridge } from './guest-node.js'

const guardName = 'kloud-guest-guard'
const megabyte = 1024 * 1024
const processes = 512
// Not needed by ordinary images, and useful for reaching other containers.
const dropped = ['NET_RAW', 'MKNOD', 'AUDIT_WRITE']
const reserved = (label: string) => /^(kloud|com\.docker)\./i.test(label)

/** Undefined for a job of the owner, which has no limits. */
export function guestOf(job: any): Guest | undefined {
  return job?.guest === undefined ? undefined : guestSchema.parse(job.guest)
}
/**
 * The project whose private networks a job uses. Its `project` is the name
 * that the containers started with, which stays when an app moves.
 */
export const networkOf = (job: any): string => job.network ?? job.project
/** Volumes that an app brought along under another name. */
export function keptVolumes(runtime: RuntimeConfig, job: any): RuntimeConfig {
  const names: Record<string, string> = job.storage ?? {}
  return {
    ...runtime,
    volumes: runtime.volumes.map((volume) =>
      Object.hasOwn(names, volume.source)
        ? { ...volume, source: names[volume.source]! }
        : volume,
    ),
  }
}
export const guestNetworkName = (project: string) => `kloud-guest-${project}`
const databaseNetwork = (project: string) => `kloud-db-${project}`

function demandPort(guest: Guest, port: number) {
  if (!guest.ports || port < guest.ports.from || port > guest.ports.to)
    throw new Error(
      guest.ports
        ? `This space can open ports ${guest.ports.from} to ${guest.ports.to}, not ${port}`
        : 'This space cannot open ports',
    )
}

/** Starts the rules, or fails so that nothing starts without them. */
export async function guard(config: ConnectorConfig, signal: AbortSignal) {
  const { find, run, call } = dockerTools(config, config.deploymentsDir, signal)
  const self = await find(`/containers/${hostname()}/json`)
  const image = process.env.MESH_IMAGE || self?.Image
  if (!image) throw new Error('Shared spaces need the packaged connector image')
  const current = await find(`/containers/${guardName}/json`)
  if (current && current.Config.Labels?.['kloud.guard'] !== 'true')
    throw new Error(`Container name ${guardName} is already in use`)
  if (current?.Config.Labels['kloud.guard.image'] !== image) {
    if (current) await run(['rm', '--force', guardName])
    await run([
      'run',
      '--detach',
      '--init',
      '--name',
      guardName,
      '--network',
      'host',
      '--restart',
      'unless-stopped',
      '--user',
      '0:0',
      '--cap-drop',
      'ALL',
      '--cap-add',
      'NET_ADMIN',
      '--security-opt',
      'no-new-privileges',
      '--read-only',
      '--no-healthcheck',
      '--label',
      'kloud.internal=true',
      '--label',
      'kloud.guard=true',
      '--label',
      `kloud.guard.image=${image}`,
      image,
      'node',
      'apps/connector/dist/guest-node.js',
    ])
  } else if (!current.State.Running)
    await call('POST', `/containers/${guardName}/start`)
  await run([
    'exec',
    guardName,
    'node',
    'apps/connector/dist/guest-node.js',
    'once',
  ])
}

/** Creates a network whose bridge the rules recognize. */
export async function guestNetwork(
  config: ConnectorConfig,
  signal: AbortSignal,
  name: string,
  project: string,
  labels: Record<string, string> = {},
  internal = false,
) {
  const { find, call } = dockerTools(config, config.deploymentsDir, signal)
  const bridge = `${guestBridge}${createHash('sha256').update(name).digest('hex').slice(0, 12)}`
  const found = await find(`/networks/${encodeURIComponent(name)}`)
  if (!found)
    await call('POST', '/networks/create', {
      Name: name,
      Driver: 'bridge',
      Internal: internal,
      EnableIPv6: false,
      Options: { 'com.docker.network.bridge.name': bridge },
      Labels: { ...labels, 'kloud.project': project, 'kloud.guest': 'true' },
    })
  else if (
    found.Labels?.['kloud.project'] !== project ||
    found.Options?.['com.docker.network.bridge.name'] !== bridge
  )
    throw new Error(`Network ${name} does not belong to this space`)
  return name
}

/** Prepares the networks of an app from a single image, and their rules. */
export async function guestNetworks(
  config: ConnectorConfig,
  signal: AbortSignal,
  project: string,
  runtime: RuntimeConfig,
) {
  await guestNetwork(config, signal, guestNetworkName(project), project)
  if (runtime.networks.includes(databaseNetwork(project)))
    await guestNetwork(config, signal, databaseNetwork(project), project, {
      'kloud.database-network': 'true',
    })
  await guard(config, signal)
}

/** An image can carry labels too, and Kloud trusts its own. */
export async function demandGuestImage(config: ConnectorConfig, image: string) {
  const { Config } = await engine(
    config.dockerSocket,
    'GET',
    `/images/${encodeURIComponent(image)}/json`,
  )
  const label = Object.keys(Config?.Labels ?? {}).find(reserved)
  if (label)
    throw new Error(`The image sets the label ${label}, which is reserved`)
}

export function guestRuntime(
  runtime: RuntimeConfig,
  guest: Guest,
  job: { project: string; network?: string; storage?: Record<string, string> },
): RuntimeConfig {
  const { project } = job
  const names = job.storage ?? {}
  for (const port of runtime.ports) demandPort(guest, port.host)
  const other = runtime.networks.find(
    (name) => name !== databaseNetwork(networkOf(job)),
  )
  if (other) throw new Error(`This space cannot join the network ${other}`)
  return {
    ...runtime,
    networks: [guestNetworkName(networkOf(job)), ...runtime.networks],
    // Volume names are shared by the whole server.
    volumes: runtime.volumes.map((volume) => ({
      ...volume,
      source: Object.hasOwn(names, volume.source)
        ? names[volume.source]!
        : `kloud-${project}_${volume.source}`,
    })),
    memoryMb: guest.memory_mb ?? undefined,
    cpus: guest.cpus ?? undefined,
  }
}

export function guestHost(guest: Guest, network: string) {
  return {
    NetworkMode: network,
    ...(guest.memory_mb === null
      ? {}
      : {
          Memory: guest.memory_mb * megabyte,
          MemorySwap: guest.memory_mb * megabyte,
        }),
    ...(guest.cpus === null ? {} : { NanoCpus: Math.round(guest.cpus * 1e9) }),
    PidsLimit: processes,
    CapDrop: dropped,
    SecurityOpt: ['no-new-privileges'],
    LogConfig: {
      Type: 'json-file',
      Config: { 'max-size': '10m', 'max-file': '3' },
    },
  }
}

// Everything else is refused, so a new Compose feature is not a new way out.
const serviceKeys = new Set([
  'command',
  'container_name',
  'cap_drop',
  'depends_on',
  'deploy',
  'entrypoint',
  'environment',
  'expose',
  'healthcheck',
  'hostname',
  'image',
  'init',
  'labels',
  'logging',
  'mem_limit',
  'mem_reservation',
  'cpus',
  'networks',
  'platform',
  'ports',
  'profiles',
  'pull_policy',
  'read_only',
  'restart',
  'security_opt',
  'stdin_open',
  'stop_grace_period',
  'stop_signal',
  'tmpfs',
  'tty',
  'user',
  'volumes',
  'working_dir',
])
const modelKeys = new Set(['name', 'services', 'networks', 'volumes'])
const empty = (value: any) =>
  value === undefined ||
  value === null ||
  value === false ||
  (typeof value === 'object' && !Object.keys(value).length)
const only = (value: any, keys: string[], where: string) => {
  for (const [key, item] of Object.entries(value ?? {}))
    if (!keys.includes(key) && !empty(item))
      throw new Error(`A shared space cannot use "${key}" in ${where}`)
}

/**
 * Rewrites a resolved Compose model. `networks` lists what must exist first.
 * Extensions (`x-`) have no effect in Compose and are removed.
 */
export function guestCompose(
  source: any,
  guest: Guest,
  owner: {
    project: string
    network?: string
    service: string
    compose: string
  },
  // Images that Kloud just built. Any other image comes from a registry, so
  // nobody can name a private image that happens to be on this server.
  built: (image: string) => boolean = () => false,
) {
  const model = structuredClone(source)
  for (const key of Object.keys(model))
    if (key.startsWith('x-')) delete model[key]
    else if (!modelKeys.has(key) && !empty(model[key]))
      throw new Error(`A shared space cannot use "${key}" in Compose`)
    else if (!modelKeys.has(key)) delete model[key]
  const networks: { name: string; internal: boolean }[] = []
  model.networks ??= {}
  for (const [key, raw] of Object.entries(model.networks) as [string, any][]) {
    const network = raw ?? {}
    // Dokploy reaches its apps through this one. Here the proxy comes to the
    // app, so its services only need it to find each other.
    if (network.external && network.name === 'dokploy-network') {
      delete network.external
      delete network.name
    }
    if (network.external) {
      if (network.name !== databaseNetwork(networkOf(owner)))
        throw new Error(`This space cannot join the network ${network.name}`)
      networks.push({ name: network.name, internal: false })
      model.networks[key] = { name: network.name, external: true }
      continue
    }
    only(
      network,
      ['name', 'driver', 'internal', 'ipam', 'attachable', 'labels'],
      `the network ${key}`,
    )
    if (network.driver && !['bridge', 'default'].includes(network.driver))
      throw new Error(`The network ${key} must use the bridge driver`)
    const name = `${owner.compose}_${key}`
    if (network.name && network.name !== name)
      throw new Error(`Remove the fixed name of the network ${key}`)
    networks.push({ name, internal: !!network.internal })
    // Made beforehand, because the rules depend on how it is made.
    model.networks[key] = { name, external: true }
  }
  for (const [key, raw] of Object.entries(model.volumes ?? {}) as [
    string,
    any,
  ][]) {
    const volume = raw ?? {}
    if (volume.external)
      throw new Error(`The volume ${key} must belong to this app`)
    only(volume, ['name', 'driver', 'labels'], `the volume ${key}`)
    if (volume.driver && volume.driver !== 'local')
      throw new Error(`The volume ${key} must use the local driver`)
    const name = `${owner.compose}_${key}`
    if (volume.name && volume.name !== name)
      throw new Error(`Remove the fixed name of the volume ${key}`)
    model.volumes[key] = { name }
  }
  // Kloud's own build already puts these on the services.
  const ownLabels: Record<string, string> = {
    'kloud.project': owner.project,
    'kloud.application': owner.service,
  }
  const services = Object.entries(model.services ?? {}) as [string, any][]
  if (guest.memory_mb !== null && services.length > 20)
    throw new Error('A shared space can run 20 services in one app')
  let asked = 0
  const memory = new Map<string, number>()
  for (const [name, service] of services) {
    for (const key of Object.keys(service))
      if (key.startsWith('x-')) delete service[key]
    const where = `the service ${name}`
    only(service, [...serviceKeys], where)
    for (const key of Object.keys(service))
      if (!serviceKeys.has(key)) delete service[key]
    for (const [label, value] of Object.entries(service.labels ?? {}))
      if (reserved(label) && ownLabels[label] !== value)
        throw new Error(`The label ${label} is reserved`)
    for (const option of service.security_opt ?? [])
      if (!/^no-new-privileges(:true)?$/.test(option))
        throw new Error(`A shared space cannot use "${option}" in ${where}`)
    for (const endpoint of Object.values(service.networks ?? {}))
      only(endpoint, ['aliases', 'priority', 'gw_priority'], where)
    if (built(service.image)) service.pull_policy = 'never'
    else delete service.pull_policy
    only(
      service.deploy,
      ['resources', 'replicas', 'restart_policy', 'placement'],
      where,
    )
    if ((service.deploy?.replicas ?? 1) !== 1)
      throw new Error(`Run one copy of ${where}`)
    only(service.deploy?.resources, ['limits', 'reservations'], where)
    only(service.deploy?.resources?.limits, ['memory', 'cpus', 'pids'], where)
    for (const volume of service.volumes ?? []) {
      if (!['volume', 'tmpfs'].includes(volume.type))
        throw new Error(
          `${where} mounts the folder ${volume.source ?? ''} of the server. Use a named volume instead.`,
        )
      if (
        volume.type === 'volume' &&
        volume.source &&
        !model.volumes?.[volume.source]
      )
        throw new Error(`The volume ${volume.source} must belong to this app`)
    }
    for (const port of service.ports ?? []) {
      const published = String(port.published ?? '')
      // Without a number Docker picks any free port of the server.
      if (!/^\d+$/.test(published))
        throw new Error(`Choose one server port for each port of ${where}`)
      demandPort(guest, Number(published))
      delete port.host_ip
    }
    const limit = Number(
      service.deploy?.resources?.limits?.memory ?? service.mem_limit ?? 0,
    )
    if (limit) memory.set(name, limit)
    asked += limit
    if (service.networks === undefined && !Object.keys(model.networks).length)
      throw new Error(`${where} has no network`)
  }
  const total = guest.memory_mb === null ? Infinity : guest.memory_mb * megabyte
  const rest = services.length - memory.size
  const share = rest ? Math.floor((total - asked) / rest) : 0
  if (asked > total || (rest && share < 16 * megabyte))
    throw new Error(
      `The services of this app need more than its ${guest.memory_mb} MB of memory. Give the app more, or lower their limits.`,
    )
  for (const [name, service] of services) {
    const cpus = Math.min(
      Number(service.deploy?.resources?.limits?.cpus ?? service.cpus) ||
        Infinity,
      guest.cpus === null ? Infinity : guest.cpus / services.length,
    )
    const bytes = memory.get(name) ?? share
    delete service.deploy
    delete service.cpus
    delete service.container_name
    Object.assign(service, {
      ...(Number.isFinite(bytes)
        ? { mem_limit: String(bytes), memswap_limit: String(bytes) }
        : {}),
      ...(Number.isFinite(cpus) ? { cpus } : {}),
      pids_limit: processes,
      cap_drop: [...new Set([...(service.cap_drop ?? []), ...dropped])],
      security_opt: ['no-new-privileges:true'],
      logging: {
        driver: 'json-file',
        options: { 'max-size': '10m', 'max-file': '3' },
      },
      labels: { ...service.labels, ...ownLabels },
    })
    delete service.mem_reservation
  }
  return { model, networks }
}

/** Prepares the networks and rules for a rewritten Compose model. */
export async function guestComposeNetworks(
  config: ConnectorConfig,
  signal: AbortSignal,
  job: { project: string; network?: string },
  networks: { name: string; internal: boolean }[],
) {
  const shared = networkOf(job)
  for (const { name, internal } of networks)
    await guestNetwork(
      config,
      signal,
      name,
      name === databaseNetwork(shared) ? shared : job.project,
      {},
      internal,
    )
  await guard(config, signal)
}

/**
 * Reads pasted Compose where nothing of this server can be read. Compose
 * follows `include`, `extends` and `env_file`, also outside its own folder.
 */
export async function isolatedCompose(
  config: ConnectorConfig,
  directory: string,
  content: string,
  project: string,
  signal: AbortSignal,
  /** The file with the variables of the app, which `.env` stands for. */
  own: string,
) {
  const docker = ['--host', dockerHost(config.dockerSocket)]
  const file = join(directory, 'guest.yaml')
  await writeFile(file, content, { mode: 0o644 })
  const name = `kloud-compose-${randomUUID()}`
  const run = (args: string[], log: (text: string) => void = () => {}) =>
    runCommand('docker', [...docker, ...args], directory, signal, log)
  let output = ''
  try {
    await run([
      'create',
      '--name',
      name,
      '--label',
      'kloud.internal=true',
      '--network',
      'none',
      '--user',
      '1000:1000',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--memory',
      '256m',
      '--pids-limit',
      '64',
      '--no-healthcheck',
      '--workdir',
      '/tmp',
      config.buildHelperImage,
      'docker',
      'compose',
      '--project-name',
      project,
      '--file',
      '/tmp/compose.yaml',
      'config',
      '--no-interpolate',
      '--no-env-resolution',
      '--format',
      'json',
    ])
    await run(['cp', file, `${name}:/tmp/compose.yaml`])
    const text = await run(['start', '--attach', name], (part) => {
      output = (output + part).slice(-1000)
    }).catch(() => {
      throw new Error(`Compose cannot read this file: ${output.trim()}`)
    })
    return demandSelfContained(
      await environmentFiles(JSON.parse(text), {
        root: '/tmp',
        folders: ['.'],
        own,
        find: async () => null,
        guest: true,
        place: 'this app',
      }),
      true,
    )
  } finally {
    await engine(
      config.dockerSocket,
      'DELETE',
      `/containers/${name}?force=true&v=true`,
    ).catch(() => {})
  }
}

/**
 * Refuses what makes Compose read files when the model is resolved.
 * `environmentFiles` has to check `env_file` before it is let through.
 */
export function demandSelfContained(model: any, checkedFiles = false) {
  for (const key of ['include', 'secrets', 'configs'])
    if (!empty(model[key]))
      throw new Error(`A shared space cannot use "${key}" in Compose`)
  for (const [name, service] of Object.entries(model.services ?? {}) as [
    string,
    any,
  ][])
    for (const key of [
      ...(checkedFiles ? [] : ['env_file']),
      'extends',
      'label_file',
    ])
      if (!empty(service[key]))
        throw new Error(
          `A shared space cannot use "${key}" in the service ${name}. Set the values in the app instead.`,
        )
  return model
}

/** Removes the containers of an app, and keeps its volumes. */
export async function removeApp(
  config: ConnectorConfig,
  project: string,
  application: string,
  /** The project it belongs to now, which names its network. */
  network = project,
) {
  const filters = encodeURIComponent(
    JSON.stringify({
      label: [`kloud.project=${project}`, `kloud.application=${application}`],
    }),
  )
  const found = await engine(
    config.dockerSocket,
    'GET',
    `/containers/json?all=true&filters=${filters}`,
  )
  let removed = 0
  const composed = new Set<string>()
  for (const container of found) {
    if (
      container.Labels?.['kloud.internal'] === 'true' ||
      container.Labels?.['kloud.database']
    )
      continue
    await engine(
      config.dockerSocket,
      'DELETE',
      `/containers/${container.Id}?force=true`,
    )
    removed++
    const compose = container.Labels?.['com.docker.compose.project']
    if (compose) composed.add(compose)
  }
  await dropGuestNetwork(config, network)
  if (composed.size)
    for (const { Name } of await engine(
      config.dockerSocket,
      'GET',
      '/networks',
    ))
      // Names of apps have no underscore, so this cannot be of another one.
      if (composed.has(Name.split('_')[0])) await dropNetwork(config, Name)
  return { removed }
}

/** Removes the network of a project in a space once no app uses it. */
export async function dropGuestNetwork(
  config: ConnectorConfig,
  project: string,
) {
  await dropNetwork(config, guestNetworkName(project))
}
export async function dropNetwork(config: ConnectorConfig, name: string) {
  const call = (method: string, path: string, body?: unknown) =>
    engine(config.dockerSocket, method, path, body)
  try {
    const found = await call('GET', `/networks/${encodeURIComponent(name)}`)
    const filters = encodeURIComponent(JSON.stringify({ network: [found.Id] }))
    const users = await call(
      'GET',
      `/containers/json?all=true&filters=${filters}`,
    )
    // Only the proxy and the like, which join again when they need to.
    if (users.some((item: any) => item.Labels?.['kloud.internal'] !== 'true'))
      return
    for (const item of users)
      await call('POST', `/networks/${encodeURIComponent(name)}/disconnect`, {
        Container: item.Id,
        Force: true,
      })
    await call('DELETE', `/networks/${encodeURIComponent(name)}`)
  } catch {
    // It is in use again, or gone already. An empty network does no harm.
  }
}
