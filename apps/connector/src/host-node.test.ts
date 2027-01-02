import { test } from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { once } from 'node:events'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addressesFor, applyHostPorts, listening } from './host-node.js'
import { startListener } from './forwarding.js'

const header = '  sl  local_address rem_address   st'
const row = (address: string, port: number, state = '0A') =>
  `   0: ${address}:${port.toString(16).toUpperCase().padStart(4, '0')} 00000000:0000 ${state}`

test('finds where a program listens', () => {
  const table = [
    header,
    row('0100007F', 3000),
    row('0A01A8C0', 4000),
    row('0100007F', 5000, '01'),
  ].join('\n')
  const found = listening(table)
  assert.deepEqual(found, [
    { address: '127.0.0.1', port: 3000 },
    { address: '192.168.1.10', port: 4000 },
  ])
  assert.deepEqual(addressesFor(found, 3000), ['127.0.0.1'])
  assert.deepEqual(addressesFor(found, 4000), ['192.168.1.10'])
  assert.deepEqual(addressesFor(found, 5000), [])
  const six = listening(
    [
      header,
      row('0'.repeat(32), 80),
      row(`${'0'.repeat(24)}01000000`, 81),
    ].join('\n'),
  )
  assert.deepEqual(addressesFor(six, 80), ['127.0.0.1', '::1'])
  assert.deepEqual(addressesFor(six, 81), ['::1'])
})

test(
  'a program that only listens on 127.0.0.1 is reached through a socket file',
  { skip: process.platform === 'win32' },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'kloud-host-'))
    const app = net.createServer((socket) => {
      socket.on('error', () => {})
      socket.on('data', (data) => socket.write(`re:${data}`))
    })
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const { port } = app.address() as net.AddressInfo
    const other = port === 65535 ? port - 1 : port + 1
    const active: Parameters<typeof applyHostPorts>[0] = new Map()
    const tables = async () => [[header, row('0100007F', port)].join('\n')]
    const entry = net.createServer().listen(0, '127.0.0.1')
    await once(entry, 'listening')
    const front = (entry.address() as net.AddressInfo).port
    entry.close()
    await once(entry, 'close')
    let listener: { close: () => void } | undefined
    try {
      const status = await applyHostPorts(active, [port, other], root, tables)
      assert.equal(status[port], '')
      assert.match(status[other]!, /Nothing listens on port/)
      const path = join(root, `${port}.sock`)
      assert.equal((await stat(path)).mode & 0o777, 0o600)
      listener = await startListener(
        {
          protocol: 'tcp',
          bind_address: '127.0.0.1',
          port: front,
          target_port: port,
          sources: [],
        },
        path,
      )
      const visitor = net.connect(front, '127.0.0.1')
      await once(visitor, 'connect')
      visitor.write('hello')
      assert.equal(String((await once(visitor, 'data'))[0]), 're:hello')
      // No longer wanted: the file goes and so do its connections.
      const closed = once(visitor, 'close')
      assert.deepEqual(await applyHostPorts(active, [], root, tables), {})
      await closed
      await assert.rejects(stat(path))
    } finally {
      listener?.close()
      await applyHostPorts(active, [], root, tables)
      app.close()
      await rm(root, { recursive: true, force: true })
    }
  },
)
