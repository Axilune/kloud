import { test } from 'node:test'
import assert from 'node:assert/strict'
import { moveNetworks, unsafeFor } from './move.js'

const owner = { project: 'shop', guest: false }
const other = { project: 'tools', guest: false }
const friend = { project: 'wiki-1', guest: true }
const second = { project: 'blog-2', guest: true }
const plan = (
  current: string[],
  from: typeof owner,
  to: typeof owner,
  compose = false,
) => moveNetworks(current, from, to, 'kloud-shop-web', compose)

test('a moved app only has the networks of its new project', () => {
  assert.deepEqual(plan(['bridge', 'kloud-db-shop', 'mine'], owner, other), {
    join: ['kloud-db-tools'],
    leave: ['kloud-db-shop'],
  })
  // Into a space: nothing of the server stays connected.
  assert.deepEqual(plan(['bridge', 'kloud-db-shop', 'mine'], owner, friend), {
    join: ['kloud-db-wiki-1', 'kloud-guest-wiki-1'],
    leave: ['bridge', 'kloud-db-shop', 'mine'],
  })
  assert.deepEqual(plan(['kloud-guest-wiki-1'], friend, second), {
    join: ['kloud-guest-blog-2'],
    leave: ['kloud-guest-wiki-1'],
  })
  assert.deepEqual(plan(['kloud-guest-wiki-1'], friend, owner), {
    join: ['bridge'],
    leave: ['kloud-guest-wiki-1'],
  })
  // Its own Compose networks stay, whoever it belongs to.
  assert.deepEqual(
    plan(['kloud-shop-web_default', 'mine'], owner, friend, true),
    { join: [], leave: ['mine'] },
  )
})
test('joining first and leaving later ends in the same place, also when undone', () => {
  for (const [start, from, to] of [
    [['bridge', 'kloud-db-shop', 'mine'], owner, friend],
    [['bridge', 'kloud-db-shop'], owner, other],
    [['kloud-guest-wiki-1', 'kloud-db-wiki-1'], friend, second],
    [['mine'], owner, friend],
  ] as const) {
    const first = plan([...start], from, to)
    const both = [...start, ...first.join]
    assert.deepEqual(plan(both, from, to).join, [])
    assert.deepEqual(plan(both, from, to).leave, first.leave)
    const back = plan(both, to, from)
    assert.deepEqual(
      [...both, ...back.join].filter((name) => !back.leave.includes(name)),
      [...start],
    )
  }
})
test('an app with access to the server cannot enter a space', () => {
  const move = {
    limits: { memory_mb: 512, cpus: 1, ports: { from: 2000, to: 2100 } },
  } as any
  const text = unsafeFor(
    {
      HostConfig: {
        Privileged: true,
        NetworkMode: 'host',
        PortBindings: {
          '80/tcp': [{ HostPort: '80' }],
          '81/tcp': [{ HostPort: '2001' }],
        },
      },
      Mounts: [
        { Type: 'bind', Source: '/var/run/docker.sock' },
        { Type: 'volume', Name: 'x' },
      ],
    },
    move,
  ).join('\n')
  assert.match(text, /full access/)
  assert.match(text, /docker\.sock/)
  assert.match(text, /network of the server/)
  assert.match(text, /port 80,/)
  assert.doesNotMatch(text, /2001/)
  assert.deepEqual(
    unsafeFor(
      { HostConfig: { NetworkMode: 'bridge', CgroupnsMode: 'host' } },
      move,
    ),
    [],
  )
})
