/**
 * Runs on the host network, so it reaches programs that only listen on
 * 127.0.0.1 or that the firewall keeps away from containers. Every port it was
 * told about becomes a socket file, which only the containers that share its
 * folder can open. It has no Docker access and no connector credential.
 */
import net from 'node:net'
import { chmod, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

/** Problems by port. An empty string means a program listens there. */
export type HostStatus = Record<string, string>
export const hostSocket = (port: number) => `${port}.sock`

/** Where programs accept connections, from the kernel's own table. */
export function listening(table: string): { address: string; port: number }[] {
  return table
    .trim()
    .split('\n')
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter((fields) => fields[3] === '0A')
    .map((fields) => {
      const [hex, port] = fields[1]!.split(':') as [string, string]
      // Every group of four bytes is written in the order of the processor.
      const bytes = hex
        .match(/.{8}/g)!
        .flatMap((word) => word.match(/../g)!.reverse())
      const address =
        bytes.length === 4
          ? bytes.map((byte) => parseInt(byte, 16)).join('.')
          : bytes.join('').match(/.{4}/g)!.join(':')
      return { address, port: parseInt(port, 16) }
    })
}
const any6 = Array(8).fill('0000').join(':'),
  loopback6 = [...Array(7).fill('0000'), '0001'].join(':')
/** Addresses to try for a port, the most likely one first. */
export function addressesFor(
  found: { address: string; port: number }[],
  port: number,
) {
  const at = found
    .filter((item) => item.port === port)
    .map((item) => item.address)
  return [
    ...new Set([
      ...(at.some((a) => a === '0.0.0.0' || a === any6 || a.startsWith('127.'))
        ? [
            at.find((a) => a.startsWith('127.') && a !== '127.0.0.1') ??
              '127.0.0.1',
          ]
        : []),
      ...(at.includes(any6) || at.includes(loopback6) ? ['::1'] : []),
      ...at.filter(
        (a) =>
          a !== '0.0.0.0' &&
          a !== any6 &&
          a !== loopback6 &&
          !a.startsWith('127.'),
      ),
    ]),
  ]
}

function pass(client: net.Socket, port: number, addresses: string[]) {
  const [host, ...rest] = addresses
  if (!host) return client.destroy()
  const upstream = net.createConnection({ host, port })
  const gone = () => upstream.destroy()
  client.once('close', gone)
  upstream.once('connect', () => {
    upstream.removeListener('error', next)
    upstream.on('error', () => client.destroy())
    upstream.on('close', () => client.destroy())
    upstream.setNoDelay(true)
    upstream.setKeepAlive(true, 60000)
    client.pipe(upstream)
    upstream.pipe(client)
  })
  const next = () => {
    client.removeListener('close', gone)
    upstream.on('error', () => {})
    upstream.destroy()
    if (!client.destroyed) pass(client, port, rest)
  }
  upstream.once('error', next)
}

type Open = { close: () => void }
export async function applyHostPorts(
  active: Map<number, Open>,
  ports: number[],
  root: string,
  tables: () => Promise<string[]>,
): Promise<HostStatus> {
  for (const [port, open] of active)
    if (!ports.includes(port)) {
      open.close()
      active.delete(port)
      await rm(join(root, hostSocket(port)), { force: true })
    }
  const look = async () => (await tables()).flatMap(listening)
  const found = await look()
  const status: HostStatus = {}
  for (const port of ports) {
    try {
      if (!active.has(port)) {
        const path = join(root, hostSocket(port))
        // Left behind when this container was stopped.
        await rm(path, { force: true })
        const clients = new Set<net.Socket>()
        const server = net.createServer({ pauseOnConnect: true }, (client) => {
          clients.add(client)
          client.on('error', () => {})
          client.on('close', () => clients.delete(client))
          void look()
            .then((now) => {
              const addresses = addressesFor(now, port)
              pass(client, port, addresses.length ? addresses : ['127.0.0.1'])
            })
            .catch(() => client.destroy())
        })
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen(path, () => {
            server.removeListener('error', reject)
            resolve()
          })
        })
        server.on('error', () => {})
        await chmod(path, 0o600)
        active.set(port, {
          close: () => {
            for (const client of clients) client.destroy()
            server.close()
          },
        })
      }
      status[port] = addressesFor(found, port).length
        ? ''
        : `Nothing listens on port ${port} on this server. Start the app, or check its port.`
    } catch (error) {
      status[port] = (error as Error).message.slice(0, 300)
    }
  }
  return status
}

async function main(root: string) {
  const active = new Map<number, Open>()
  const tables = () =>
    Promise.all(
      ['/proc/net/tcp', '/proc/net/tcp6'].map((path) =>
        readFile(path, 'utf8').catch(() => ''),
      ),
    )
  let reported = ''
  for (;;) {
    try {
      const ports = JSON.parse(
        await readFile(join(root, 'desired.json'), 'utf8'),
      ) as number[]
      const status = JSON.stringify(
        await applyHostPorts(active, ports, root, tables),
      )
      if (status !== reported) {
        await writeFile(join(root, 'status.new'), status, { mode: 0o644 })
        await rename(join(root, 'status.new'), join(root, 'status.json'))
        reported = status
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        console.error('Programs on this server:', (error as Error).message)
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
  await main('/etc/kloud-host')
}
