import { test } from 'node:test'
import assert from 'node:assert/strict'
import { collect } from './docker.js'
import { readCpu, readMemory, volumeSizes } from './server-metrics.js'

test('server numbers come from the kernel, without counting guests twice', () => {
  assert.deepEqual(
    readCpu('cpu  10 0 20 60 10 0 0 0 5 0\ncpu0 1 1 1\ncpu1 1 1 1\nintr 1\n'),
    { total: 100, busy: 30, cores: 2 },
  )
  assert.deepEqual(
    readMemory('MemTotal:    1000 kB\nMemFree: 1 kB\nMemAvailable:  400 kB\n'),
    { memory: 600 * 1024, memory_total: 1000 * 1024 },
  )
})
test('traffic is the difference between two snapshots, and disk counts volumes', async () => {
  const id = 'a'.repeat(64)
  let received = 1000
  const get = async (_: string, path: string) => {
    if (path.startsWith('/containers/json'))
      return [
        {
          Id: id,
          Names: ['/db'],
          State: 'running',
          Mounts: [
            { Type: 'volume', Name: 'data' },
            { Type: 'bind', Source: '/x' },
          ],
        },
      ]
    if (path === '/info') return { MemTotal: 1 }
    return {
      cpu_stats: {},
      networks: { eth0: { rx_bytes: received, tx_bytes: 0 } },
    }
  }
  const previous = new Map()
  const sizes = () =>
    new Map([['data', { name: 'data', size: 42, used: true }]])
  const first = await collect('', 'h', get, previous, sizes)
  assert.equal(first.containers[0]!.rx, undefined)
  assert.equal(first.containers[0]!.disk, 42)
  previous.get(id).traffic.at -= 10_000
  received = 21_000
  const second = await collect('', 'h', get, previous, sizes)
  assert.ok(Math.abs(second.containers[0]!.rx! - 2000) < 50)
  received = 0
  await new Promise((resolve) => setTimeout(resolve, 5))
  // The container was recreated.
  assert.equal(
    (await collect('', 'h', get, previous, sizes)).containers[0]!.rx,
    0,
  )
})
test('volume sizes are not asked for right away', () => {
  let asked = 0
  const sizes = volumeSizes('', async () => void asked++)
  sizes()
  sizes()
  assert.equal(asked, 0)
})
