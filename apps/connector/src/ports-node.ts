/**
 * Runs on the host network of a public server and hands each published port to
 * the private network. It has no Docker access and no connector credential.
 */
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import type { MeshPublish } from '@kloud/protocol/mesh'
import { startListener } from './forwarding.js'

export interface PortsDesired {
  // Address of the private network container on this server.
  address: string
  // `host` replaces that address for a single port.
  ports: (MeshPublish & { host?: string })[]
}
/** An empty string means the port is open. */
export type PortsStatus = Record<string, string>

type Listener = { hash: string; close: () => void }
/** Changes only the ports that differ, so other connections are kept. */
export async function applyPorts(
  active: Map<string, Listener>,
  desired: PortsDesired,
  bindings = ['0.0.0.0', '::'],
): Promise<PortsStatus> {
  const wanted = new Map(
    desired.ports.map((rule) => [
      rule.key,
      { rule, hash: JSON.stringify([rule, desired.address]) },
    ]),
  )
  for (const [key, listener] of active)
    if (wanted.get(key)?.hash !== listener.hash) {
      listener.close()
      active.delete(key)
    }
  const status: PortsStatus = {}
  for (const [key, { rule, hash }] of wanted) {
    status[key] = ''
    if (active.has(key)) continue
    const opened: { close: () => void }[] = []
    try {
      for (const bind_address of bindings)
        try {
          opened.push(
            await startListener(
              {
                protocol: rule.protocol,
                bind_address,
                port: rule.port,
                target_port: rule.mesh_port,
                sources: rule.sources,
              },
              rule.host ?? desired.address,
              { proxyProtocol: rule.proxy_protocol },
            ),
          )
        } catch (error) {
          const { code } = error as NodeJS.ErrnoException
          // Servers without IPv6 still publish on IPv4.
          if (
            bind_address === '::' &&
            (code === 'EAFNOSUPPORT' || code === 'EADDRNOTAVAIL')
          )
            continue
          throw error
        }
      active.set(key, {
        hash,
        close: () => opened.forEach((listener) => listener.close()),
      })
    } catch (error) {
      opened.forEach((listener) => listener.close())
      status[key] =
        (error as NodeJS.ErrnoException).code === 'EADDRINUSE'
          ? `Port ${rule.port} is already in use on this server`
          : (error as Error).message.slice(0, 300)
    }
  }
  return status
}

async function main(root: string) {
  const active = new Map<string, Listener>()
  let reported = ''
  for (;;) {
    try {
      const desired = JSON.parse(
        await readFile(join(root, 'desired.json'), 'utf8'),
      ) as PortsDesired
      const status = JSON.stringify(await applyPorts(active, desired))
      if (status !== reported) {
        await writeFile(join(root, 'status.new'), status, { mode: 0o644 })
        await rename(join(root, 'status.new'), join(root, 'status.json'))
        reported = status
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        console.error('Published ports:', (error as Error).message)
    }
    await delay(1000)
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  for (const name of ['SIGTERM', 'SIGINT'] as const)
    process.once(name, () => process.exit(0))
  await main('/etc/kloud-ports')
}
