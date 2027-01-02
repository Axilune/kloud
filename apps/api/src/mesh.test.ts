import { test } from 'node:test'
import assert from 'node:assert/strict'

const key = (letter: string) => `${letter.repeat(42)}A=`

test('servers without a public address are relayed through one that has', async () => {
  process.env.DATABASE_URL ??= 'postgres://unused'
  const { meshPeers } = await import('./mesh.js')
  const node = (number: number, endpoint: string | null, online = true) => ({
    id: String(number),
    number,
    endpoint,
    online,
    public_key: key('abcd'[number]!),
  })
  const nodes = [node(1, null), node(2, 'vps:51820'), node(3, null)]
  const home = meshPeers(nodes, '1')
  assert.equal(home.length, 1)
  assert.deepEqual(home[0]!.allowed_ips, ['100.127.0.2', '100.127.0.3'])
  assert.equal(home[0]!.keepalive, true)
  // With two public addresses, both sides dial. One of them may be closed.
  const open = [node(1, 'a:51820'), node(2, 'b:51820'), node(3, null)]
  for (const id of ['1', '2'])
    assert.deepEqual(
      meshPeers(open, id).map((peer) => peer.keepalive),
      [true, false],
    )
  // The relay knows both sides directly.
  assert.deepEqual(
    meshPeers(nodes, '2').map((peer) => peer.allowed_ips),
    [['100.127.0.1'], ['100.127.0.3']],
  )
  // A second public server takes over when the first is offline.
  const spare = [node(1, null), node(2, 'a:1', false), node(3, 'b:1')]
  assert.equal(meshPeers(spare, '1').length, 2)
  assert.deepEqual(meshPeers([node(1, null), node(3, null)], '1'), [])
})
