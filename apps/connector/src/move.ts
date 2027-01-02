/**
 * Gives a running app or database the networks of another project. Its
 * containers keep their names, labels and volumes, so nothing restarts.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { moveSchema, type Move } from '@kloud/protocol/move'
import type { ConnectorConfig } from './config.js'
import { formatComposeEnvironment } from './compose-environment.js'
import { dockerHost, runComposeConfig } from './deployment-process.js'
import {
  guard,
  guestCompose,
  guestHost,
  dropGuestNetwork,
  guestNetwork,
  guestNetworkName,
  isolatedCompose,
} from './guest.js'
import { dockerTools } from './mesh.js'
import { leaveNetworks, roundsDone } from './handover.js'

const databaseNetwork = (project: string) => `kloud-db-${project}`
const composeName = (move: Move) => `kloud-${move.project}-${move.application}`

/** Networks a container has after the move, next to the ones it should lose. */
export function moveNetworks(
  current: string[],
  from: Move['from'],
  to: Move['from'],
  compose: string,
  isCompose: boolean,
) {
  const next = new Set<string>()
  let own = false
  for (const name of current) {
    if (name === databaseNetwork(from.project))
      next.add(databaseNetwork(to.project))
    else if (name === databaseNetwork(to.project)) next.add(name)
    else if (name === guestNetworkName(from.project)) own = true
    else if (isCompose && name.startsWith(`${compose}_`)) next.add(name)
    // Someone else's space must not stay connected to anything of this server.
    else if (!to.guest) next.add(name)
    else own = true
  }
  if (own && !isCompose) {
    if (to.guest) next.add(guestNetworkName(to.project))
    else if (!next.size) next.add('bridge')
  }
  return {
    join: [...next].filter((name) => !current.includes(name)),
    leave: current.filter((name) => !next.has(name)),
  }
}
/** What would let an app out of its space, in words for the person moving it. */
export function unsafeFor(container: any, move: Move) {
  const host = container.HostConfig ?? {}
  const found: string[] = []
  if (host.Privileged) found.push('runs with full access to the server')
  if (host.CapAdd?.length)
    found.push(`asks for extra rights (${host.CapAdd.join(', ')})`)
  for (const mount of container.Mounts ?? [])
    if (mount.Type === 'bind')
      found.push(`uses the folder ${mount.Source} of the server`)
  if (host.Devices?.length || host.DeviceRequests?.length)
    found.push('uses a device of the server')
  for (const [key, label] of [
    ['NetworkMode', 'network'],
    ['PidMode', 'processes'],
    ['IpcMode', 'memory'],
    ['UTSMode', 'name'],
    ['UsernsMode', 'users'],
  ] as const)
    if (/^(host$|container:)/.test(host[key] ?? ''))
      found.push(`shares the ${label} of the server or of another container`)
  if (
    (host.SecurityOpt ?? []).some(
      (option: string) => !option.startsWith('no-new-privileges'),
    )
  )
    found.push('turns off protections of the server')
  if (host.VolumesFrom?.length) found.push('shares storage with a container')
  if (move.limits?.ports === null || move.limits?.ports) {
    const range = move.limits.ports
    for (const list of Object.values(host.PortBindings ?? {}) as any[])
      for (const { HostPort } of list ?? [])
        if (!range || +HostPort < range.from || +HostPort > range.to)
          found.push(
            range
              ? `opens port ${HostPort}, and that space can open ${range.from} to ${range.to}`
              : `opens port ${HostPort}, and that space cannot open ports`,
          )
  }
  return [...new Set(found)]
}

export async function moveApp(config: ConnectorConfig, raw: unknown) {
  const move = moveSchema.parse(raw)
  const signal = AbortSignal.timeout(50000)
  const tools = dockerTools(config, config.deploymentsDir, signal)
  const { call, find } = tools
  const labels = move.database
    ? [`kloud.database=${move.database}`]
    : [`kloud.project=${move.project}`, `kloud.application=${move.application}`]
  const all = (await call('GET', '/containers/json?all=true')) as any[]
  const mine = all.filter(
    (item) =>
      item.Labels?.['kloud.internal'] !== 'true' &&
      labels.every((label) => {
        const [key, value] = label.split('=')
        return item.Labels?.[key!] === value
      }),
  )
  const containers = []
  for (const item of mine) {
    const container = await find(`/containers/${item.Id}/json`)
    if (container) containers.push(container)
  }
  const compose = composeName(move)
  const isCompose = containers.some(
    (item) => item.Config.Labels?.['com.docker.compose.project'] === compose,
  )
  const plan = (container: any, from = move.from, to = move.to) =>
    moveNetworks(
      Object.keys(container.NetworkSettings.Networks ?? {}),
      from,
      to,
      compose,
      isCompose,
    )

  if (move.action === 'move-inspect') {
    const problems: string[] = []
    const volumes: string[] = []
    for (const container of containers) {
      for (const mount of container.Mounts ?? [])
        if (mount.Type === 'volume') volumes.push(mount.Name)
      if (!move.to.guest) continue
      for (const text of unsafeFor(container, move))
        problems.push(`${container.Name.slice(1)} ${text}`)
    }
    // Storage that another app also uses would be shared across the border.
    if (move.from.guest !== move.to.guest)
      for (const item of all)
        if (!mine.includes(item))
          for (const mount of item.Mounts ?? [])
            if (mount.Type === 'volume' && volumes.includes(mount.Name))
              problems.push(
                `The storage ${mount.Name} is also used by another app`,
              )
    if (move.to.guest && move.compose) {
      await mkdir(config.deploymentsDir, { recursive: true })
      const folder = await mkdtemp(join(config.deploymentsDir, 'move-'))
      try {
        const env = join(folder, 'runtime.env')
        const model = await isolatedCompose(
          config,
          folder,
          move.compose.content,
          compose,
          signal,
          env,
        )
        const file = join(folder, 'model.json')
        await writeFile(file, JSON.stringify(model), { mode: 0o600 })
        await writeFile(
          env,
          formatComposeEnvironment(move.compose.environment),
          { mode: 0o600 },
        )
        const resolved = JSON.parse(
          await runComposeConfig(
            [
              '--host',
              dockerHost(config.dockerSocket),
              'compose',
              '--env-file',
              env,
              '--project-name',
              compose,
              '--file',
              file,
              'config',
              '--format',
              'json',
            ],
            folder,
            signal,
          ),
        )
        guestCompose(resolved, move.limits!, {
          project: move.project,
          network: move.to.project,
          service: move.application,
          compose,
        })
      } catch (error) {
        problems.push(
          error instanceof Error
            ? error.message
            : 'Its Compose file is refused',
        )
      } finally {
        await rm(folder, { recursive: true, force: true })
      }
    }
    const networks = [
      ...new Set(containers.flatMap((item) => plan(item).leave)),
    ]
    let memory = 0
    for (const container of containers)
      if (container.State.Running) {
        const stats = await call(
          'GET',
          `/containers/${container.Id}/stats?stream=false&one-shot=true`,
        )
        memory += Number(stats.memory_stats?.usage) || 0
        memory -= Number(stats.memory_stats?.stats?.inactive_file) || 0
      }
    return {
      containers: containers.length,
      running: containers.filter((item) => item.State.Running).length,
      problems: [...new Set(problems)].slice(0, 20),
      volumes: [...new Set(volumes)],
      leaves: networks,
      memory: Math.max(0, memory),
      compose: isCompose,
    }
  }

  if (move.action === 'move-detach') {
    const left = containers
      .map((item) => ({ id: item.Id, item, networks: plan(item).leave }))
      .filter((item) => item.networks.length)
    if (left.length)
      await leaveNetworks(left, async () => {
        for (const { id, item, networks } of left)
          for (const network of networks)
            await call(
              'POST',
              `/networks/${encodeURIComponent(network)}/disconnect`,
              { Container: id, Force: !item.State.Running },
            )
      })
    await dropGuestNetwork(config, move.from.project)
    if (move.to.guest && move.limits) {
      const limits = { ...move.limits }
      // An app with several containers shares what it may use.
      if (limits.memory_mb)
        limits.memory_mb = Math.floor(limits.memory_mb / containers.length)
      if (limits.cpus) limits.cpus /= containers.length
      const host = guestHost(limits, '')
      for (const container of containers)
        await call('POST', `/containers/${container.Id}/update`, {
          ...('Memory' in host
            ? { Memory: host.Memory, MemorySwap: host.MemorySwap }
            : {}),
          ...('NanoCpus' in host ? { NanoCpus: host.NanoCpus } : {}),
          PidsLimit:
            move.database && container.Config.Image.includes('clickhouse')
              ? 4096
              : host.PidsLimit,
        })
    }
    return { ok: true }
  }

  const connect = (network: string, container: any, endpoint?: any) =>
    call('POST', `/networks/${encodeURIComponent(network)}/connect`, {
      Container: container.Id,
      ...(network === 'bridge'
        ? {}
        : {
            EndpointConfig: {
              Aliases: [
                ...new Set([
                  container.Name.slice(1),
                  ...(endpoint?.Aliases ?? []).filter(
                    (alias: string) => !container.Id.startsWith(alias),
                  ),
                ]),
              ],
            },
          }),
    })
  const database = databaseNetwork(move.to.project)
  const wanted = new Set(containers.flatMap((item) => plan(item).join))
  for (const network of wanted) {
    if (network === 'bridge') continue
    const marks: Record<string, string> =
      network === database ? { 'kloud.database-network': 'true' } : {}
    if (move.to.guest)
      await guestNetwork(config, signal, network, move.to.project, marks)
    else if (!(await find(`/networks/${encodeURIComponent(network)}`)))
      await call('POST', '/networks/create', {
        Name: network,
        Labels: { ...marks, 'kloud.project': move.to.project },
      })
  }
  // The rules of a space depend on how a network was made. Its containers keep
  // running while it is made again, and cannot reach each other for a moment.
  if (isCompose && move.from.guest !== move.to.guest) {
    const names = new Set(
      containers.flatMap((item) =>
        Object.keys(item.NetworkSettings.Networks ?? {}).filter((name) =>
          name.startsWith(`${compose}_`),
        ),
      ),
    )
    for (const name of names) {
      const old = await find(`/networks/${encodeURIComponent(name)}`)
      if ((old?.Labels?.['kloud.guest'] === 'true') === move.to.guest) continue
      const members = containers.filter(
        (item) => item.NetworkSettings.Networks?.[name],
      )
      // Anything else in it, like the proxy, joins again by itself.
      for (const id of Object.keys(old?.Containers ?? {}))
        await call('POST', `/networks/${encodeURIComponent(name)}/disconnect`, {
          Container: id,
          Force: true,
        })
      if (old) await call('DELETE', `/networks/${encodeURIComponent(name)}`)
      if (move.to.guest)
        await guestNetwork(
          config,
          signal,
          name,
          move.project,
          {},
          !!old?.Internal,
        )
      else
        await call('POST', '/networks/create', {
          Name: name,
          Driver: 'bridge',
          Internal: !!old?.Internal,
          Labels: {
            'com.docker.compose.project': compose,
            'com.docker.compose.network': name.slice(compose.length + 1),
          },
        })
      for (const container of members)
        await connect(name, container, container.NetworkSettings.Networks[name])
    }
  }
  if (move.to.guest) await guard(config, signal)
  for (const container of containers) {
    const current = container.NetworkSettings.Networks ?? {}
    const endpoint =
      current[databaseNetwork(move.from.project)] ?? Object.values(current)[0]
    for (const network of plan(container).join)
      await connect(network, container, endpoint)
  }
  if (isCompose && move.from.guest !== move.to.guest) await roundsDone(20000)
  return { ok: true }
}
