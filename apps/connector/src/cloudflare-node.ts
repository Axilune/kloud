/**
 * Gives the Cloudflare client on this server a fixed local port for every
 * route. Nothing listens outside this container, which shares its network
 * with that client. It has no Docker access and no credential.
 */
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { applyPorts, type PortsDesired } from './ports-node.js'

export interface CloudflareDesired {
  desired: string
  ports: PortsDesired['ports']
  // Local port where each Cloudflare client reports its connections.
  tunnels: { id: string; metrics: number }[]
}
export interface CloudflareNodeStatus {
  desired: string
  services: Record<string, string>
  tunnels: Record<string, number>
}

async function connections(port: number) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/ready`, {
      signal: AbortSignal.timeout(2000),
    })
    const body = (await response.json()) as { readyConnections?: number }
    return Number(body.readyConnections) || 0
  } catch {
    return 0
  }
}

const root = '/etc/kloud-cloudflare'
const active: Parameters<typeof applyPorts>[0] = new Map()
let reported = ''
for (const name of ['SIGTERM', 'SIGINT'] as const)
  process.once(name, () => process.exit(0))
for (;;) {
  try {
    const desired = JSON.parse(
      await readFile(join(root, 'desired.json'), 'utf8'),
    ) as CloudflareDesired
    const ports = await applyPorts(
      active,
      { address: '127.0.0.1', ports: desired.ports },
      ['127.0.0.1'],
    )
    const status = JSON.stringify({
      desired: desired.desired,
      services: Object.fromEntries(
        Object.entries(ports).filter(([, error]) => error),
      ),
      tunnels: Object.fromEntries(
        await Promise.all(
          desired.tunnels.map(
            async ({ id, metrics }) =>
              [id, await connections(metrics)] as const,
          ),
        ),
      ),
    } satisfies CloudflareNodeStatus)
    if (status !== reported) {
      await writeFile(join(root, 'status.new'), status, { mode: 0o644 })
      await rename(join(root, 'status.new'), join(root, 'status.json'))
      reported = status
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      console.error('Cloudflare routes:', (error as Error).message)
  }
  await delay(1000)
}
