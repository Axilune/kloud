import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  leaveNetworks,
  nextRound,
  roundsDone,
  routeNetwork,
} from './handover.js'

test('visitors use the new network before the old one goes', async () => {
  const stop = new AbortController()
  const container = {
    Id: 'a',
    NetworkSettings: {
      Networks: {
        bridge: { IPAddress: '172.17.0.2' },
        'kloud-guest-x': { IPAddress: '172.20.0.2' },
      } as Record<string, { IPAddress: string }>,
    },
  }
  assert.equal(routeNetwork(container), 'bridge')
  assert.equal(routeNetwork(container, 'kloud-guest-x'), 'kloud-guest-x')
  const used: Record<string, string | undefined> = {}
  const loop = (name: string, work: number) =>
    (async () => {
      while (!stop.signal.aborted) {
        const network = routeNetwork(container)
        await new Promise((resolve) => setTimeout(resolve, work))
        used[name] = network
        await nextRound(name, 60000, stop.signal)
      }
    })()
  const running = [loop('proxy', 30), loop('mesh', 120)]
  // Once both are known, the slow one is in the middle of a round again that
  // still saw the old network.
  await new Promise((resolve) => setTimeout(resolve, 200))
  void roundsDone(1000)
  await new Promise((resolve) => setTimeout(resolve, 60))
  await leaveNetworks([{ id: 'a', networks: ['bridge'] }], async () => {
    assert.deepEqual(used, { proxy: 'kloud-guest-x', mesh: 'kloud-guest-x' })
  })
  stop.abort()
  await Promise.all(running)
})
