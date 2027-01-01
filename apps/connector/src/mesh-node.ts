/**
 * Runs inside the network container: owns the WireGuard interface and forwards
 * declared services. It has no Docker access and no connector credential.
 */
import { execFile } from 'node:child_process'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { meshPort, meshSubnet, type MeshPeer } from '@kloud/protocol/mesh'
import { startListener } from './forwarding.js'
import type { MeshDesired, MeshStatus } from './mesh.js'

const exec = promisify(execFile)
const device = 'kloud0'

export function wireguardConfig(privateKey: string, peers: MeshPeer[]) {
  return [
    '[Interface]',
    `PrivateKey = ${privateKey}`,
    `ListenPort = ${meshPort}`,
    ...peers.flatMap((peer) => [
      '',
      '[Peer]',
      `PublicKey = ${peer.public_key}`,
      ...(peer.preshared_key ? [`PresharedKey = ${peer.preshared_key}`] : []),
      `AllowedIPs = ${peer.allowed_ips.map((ip) => `${ip}/32`).join(', ')}`,
      ...(peer.endpoint ? [`Endpoint = ${peer.endpoint}`] : []),
      ...(peer.keepalive ? ['PersistentKeepalive = 25'] : []),
    ]),
    '',
  ].join('\n')
}
export function parseHandshakes(dump: string) {
  return Object.fromEntries(
    dump
      .trim()
      .split('\n')
      .slice(1)
      .map((line) => line.split('\t'))
      .filter((fields) => Number(fields[4]) > 0)
      .map((fields) => [fields[0]!, Number(fields[4])]),
  ) as Record<string, number>
}

async function interfaceUp(address: string) {
  const ip = (...args: string[]) => exec('ip', args)
  await ip('link', 'del', device).catch(() => {})
  try {
    await ip('link', 'add', device, 'type', 'wireguard')
  } catch {
    throw new Error(
      'WireGuard is unavailable. This server needs Linux 5.6 or newer with the wireguard kernel module.',
    )
  }
  await ip('address', 'add', `${address}/16`, 'dev', device)
  await ip('link', 'set', device, 'mtu', '1420', 'up')
  // Relayed packets may only go back into the private network, never onto the
  // Docker networks this container joins.
  await ip('rule', 'del', 'iif', device).catch(() => {})
  await ip('rule', 'add', 'iif', device, 'lookup', '51820')
  await ip('route', 'replace', meshSubnet, 'dev', device, 'table', '51820')
  await ip('route', 'replace', 'unreachable', 'default', 'table', '51820')
}

async function main(root: string) {
  const status: MeshStatus = {
    desired: '',
    error: null,
    handshakes: {},
    services: {},
  }
  const active = new Map<string, { hash: string; close: () => void }>()
  let applied = '',
    address = '',
    tunnel = '',
    reported = 0,
    resolved = 0
  for (;;) {
    try {
      const text = await readFile(join(root, 'desired.json'), 'utf8')
      const desired = JSON.parse(text) as MeshDesired
      const retry = Object.keys(status.services).length > 0
      if (text !== applied || retry) {
        if (desired.address !== address) {
          await interfaceUp(desired.address)
          address = desired.address
          tunnel = ''
        }
        const key = (await readFile(join(root, 'private.key'), 'utf8')).trim()
        const next = wireguardConfig(key, desired.peers)
        if (next !== tunnel) {
          await syncTunnel(next)
          tunnel = next
          resolved = Date.now()
        }
        const wanted = new Map(
          desired.forwards.map((rule) => [
            `${rule.bind}:${rule.protocol}:${rule.port}`,
            rule,
          ]),
        )
        const hashOf = (rule: MeshDesired['forwards'][number]) =>
          JSON.stringify([rule, desired.address, desired.local])
        for (const [id, listener] of active) {
          const rule = wanted.get(id)
          if (!rule || hashOf(rule) !== listener.hash) {
            listener.close()
            active.delete(id)
          }
        }
        const failed: Record<string, string> = {}
        for (const [id, rule] of wanted)
          if (!active.has(id))
            try {
              const listener = await startListener(
                {
                  protocol: rule.protocol,
                  bind_address:
                    rule.bind === 'mesh' ? desired.address : desired.local,
                  port: rule.port,
                  target_port: rule.target_port,
                  sources:
                    rule.bind === 'mesh' ? (rule.sources ?? [meshSubnet]) : [],
                },
                rule.host,
              )
              active.set(id, { ...listener, hash: hashOf(rule) })
            } catch (error) {
              if (!rule.key.startsWith('use-'))
                failed[rule.key] = (error as Error).message.slice(0, 300)
              else throw error
            }
        status.services = failed
        status.desired = desired.desired
        applied = text
      }
      status.handshakes = parseHandshakes(
        (await exec('wg', ['show', device, 'dump'])).stdout,
      )
      // Follow dynamic DNS names when a peer has gone quiet.
      const now = Date.now()
      if (
        now - resolved > 60000 &&
        desired.peers.some(
          (peer) =>
            peer.endpoint &&
            now / 1000 - (status.handshakes[peer.public_key] ?? 0) > 180,
        )
      ) {
        await syncTunnel(tunnel)
        resolved = now
      }
      status.error = null
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        status.error = (error as Error).message.slice(0, 500)
        applied = ''
      }
    }
    if (Date.now() - reported > 2000 || status.desired) {
      const next = join(root, 'status.new')
      await writeFile(next, JSON.stringify(status), { mode: 0o644 })
      await rename(next, join(root, 'status.json'))
      reported = Date.now()
    }
    await delay(1000)
  }
}
async function syncTunnel(content: string) {
  const file = '/tmp/kloud-wireguard.conf'
  await writeFile(file, content, { mode: 0o600 })
  await exec('wg', ['syncconf', device, file], { timeout: 20000 })
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  for (const name of ['SIGTERM', 'SIGINT'] as const)
    process.once(name, () => process.exit(0))
  await main('/etc/kloud-mesh')
}
