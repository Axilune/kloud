import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  meshEndpointSchema,
  meshTargetSchema,
  storageEndpointAllowed,
} from '@kloud/protocol/mesh'
import { publicKey } from './mesh.js'
import { parseHandshakes, wireguardConfig } from './mesh-node.js'

test('public keys match the output of wg pubkey', () => {
  assert.equal(
    publicKey('dwdtCnMYpX08FsFyUbJmRd9ML4frwJkqwXf7pR25LCo='),
    'KVPpfcoSKfl8YAvsLBf+6qs1zkvt9msdQvFqRJ3FwF8=',
  )
})
test('only peers with a public address get an endpoint', () => {
  const text = wireguardConfig('private', [
    {
      public_key: 'a',
      endpoint: 'vps.example.com:51820',
      allowed_ips: ['100.127.0.1', '100.127.0.3'],
      keepalive: true,
    },
    {
      public_key: 'b',
      endpoint: null,
      allowed_ips: ['100.127.0.2'],
      keepalive: false,
    },
  ])
  assert.match(text, /AllowedIPs = 100\.127\.0\.1\/32, 100\.127\.0\.3\/32/)
  assert.equal(text.match(/Endpoint/g)?.length, 1)
  assert.equal(text.match(/PersistentKeepalive/g)?.length, 1)
})
test('handshakes skip the interface line and peers never seen', () => {
  assert.deepEqual(
    parseHandshakes(
      'private\tpublic\t51820\toff\nA\t(none)\t1.2.3.4:51820\t100.127.0.1/32\t1700000000\t1\t2\t25\nB\t(none)\t(none)\t100.127.0.2/32\t0\t0\t0\toff\n',
    ),
    { A: 1700000000 },
  )
})
test('addresses, targets and storage endpoints are validated', () => {
  assert.equal(meshEndpointSchema.parse('203.0.113.4'), '203.0.113.4:51820')
  assert.equal(
    meshEndpointSchema.parse('vps.example.com:4000'),
    'vps.example.com:4000',
  )
  for (const bad of ['', 'a b', 'host:0', 'host:1:2', 'host\nPostUp = x'])
    assert.equal(meshEndpointSchema.safeParse(bad).success, false, bad)
  assert.equal(
    meshTargetSchema.safeParse({
      kind: 'address',
      host: '127.0.0.1',
      port: 9000,
    }).success,
    false,
  )
  assert.equal(storageEndpointAllowed('http://kloud-mesh:9000'), true)
  assert.equal(storageEndpointAllowed('https://s3.example.com'), true)
  for (const bad of [
    'http://s3.example.com',
    'http://kloud-mesh.example.com',
    'http://a:b@kloud-mesh:9000',
  ])
    assert.equal(storageEndpointAllowed(bad), false, bad)
})
