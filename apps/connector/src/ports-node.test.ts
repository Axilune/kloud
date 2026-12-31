import { test } from 'node:test'
import assert from 'node:assert/strict'
import dgram from 'node:dgram'
import net from 'node:net'
import { once } from 'node:events'
import type { MeshPublish } from '@kloud/protocol/mesh'
import { applyPorts } from './ports-node.js'
import { renderNginx } from './proxy.js'

const local = ['127.0.0.1']
async function freePort() {
  const server = net.createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as net.AddressInfo
  server.close()
  await once(server, 'close')
  return port
}
const rule = (
  key: string,
  protocol: 'tcp' | 'udp',
  port: number,
  mesh_port: number,
  proxy_protocol = false,
): MeshPublish => ({
  key,
  protocol,
  port,
  mesh_port,
  proxy_protocol,
  sources: [],
})

test('published ports carry TCP and UDP, and a change leaves other connections open', async () => {
  const seen: string[] = []
  const echo = net.createServer((socket) => {
    socket.on('error', () => {})
    socket.on('data', (data) => {
      seen.push(data.toString())
      socket.write(data)
    })
  })
  echo.listen(0, '127.0.0.1')
  await once(echo, 'listening')
  const tcpTarget = (echo.address() as net.AddressInfo).port
  const udp = dgram.createSocket('udp4')
  udp.on('message', (data, peer) =>
    udp.send(`re:${data}`, peer.port, peer.address),
  )
  udp.bind(0, '127.0.0.1')
  await once(udp, 'listening')
  const active: Parameters<typeof applyPorts>[0] = new Map()
  const [game, proxied, voice] = [
    await freePort(),
    await freePort(),
    await freePort(),
  ]
  const base = [
    rule('game', 'tcp', game, tcpTarget),
    rule('voice', 'udp', voice, udp.address().port),
  ]
  const apply = (ports: MeshPublish[]) =>
    applyPorts(active, { address: '127.0.0.1', ports }, local)
  try {
    assert.deepEqual(await apply(base), { game: '', voice: '' })
    const player = net.connect(game, '127.0.0.1')
    await once(player, 'connect')
    player.write('one')
    assert.equal(String((await once(player, 'data'))[0]), 'one')
    const caller = dgram.createSocket('udp4')
    caller.send('hi', voice, '127.0.0.1')
    assert.equal(String((await once(caller, 'message'))[0]), 're:hi')
    caller.close()

    // One more port, and one that something else already holds.
    const status = await apply([
      ...base,
      rule('proxied', 'tcp', proxied, tcpTarget, true),
      rule('taken', 'tcp', tcpTarget, tcpTarget),
    ])
    assert.equal(status.proxied, '')
    assert.match(status.taken!, /already in use/)
    player.write('two')
    assert.equal(String((await once(player, 'data'))[0]), 'two')

    const visitor = net.connect(proxied, '127.0.0.1')
    await once(visitor, 'connect')
    const { localPort } = visitor
    visitor.write('hello')
    let answer = ''
    while (!answer.endsWith('hello'))
      answer += String((await once(visitor, 'data'))[0])
    assert.equal(
      answer,
      `PROXY TCP4 127.0.0.1 127.0.0.1 ${localPort} ${proxied}\r\nhello`,
    )
    visitor.destroy()
    // Removing a port also ends its connections.
    const closed = once(player, 'close')
    assert.deepEqual(await apply([]), {})
    await closed
    assert.equal(active.size, 0)
  } finally {
    await apply([])
    echo.close()
    udp.close()
  }
})
test('NGINX streams tunnels without limits and leaves other routes as they were', () => {
  const route = (external?: boolean) =>
    renderNginx(
      [
        {
          config: {
            hostname: 'media.example.com',
            path: '/',
            port: 30000,
            container: 'x',
            https: false,
            redirect: true,
          },
          address: '172.18.0.2',
          certificate: false,
          external,
        },
      ],
      'a'.repeat(64),
    )
  assert.match(route(true), /proxy_buffering off;.*client_max_body_size 0;/)
  assert.doesNotMatch(route(), /proxy_buffering|client_max_body_size/)
})
