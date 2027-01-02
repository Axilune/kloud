/** The log of a real container, over a restart. Needs Docker. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { LogEntry } from '@kloud/protocol/logs'
import { containerLogs } from './container-logs.js'
import { readConfig } from './config.js'

const docker = (...args: string[]) =>
  execFileSync('docker', args, { encoding: 'utf8' }).trim()
test(
  'a real log is followed over a restart, each line once',
  { skip: !process.env.KLOUD_LIVE_LOGS, timeout: 120000 },
  async () => {
    const config = readConfig({
      API_URL: 'https://test.example',
      CONNECTOR_TOKEN: 'x'.repeat(43),
    })
    // The pauses are for Docker, which reads the two outputs separately.
    const container = docker(
      'run',
      '-d',
      'alpine',
      'sh',
      '-c',
      'for i in 1 2 3 4 5; do echo out $i; sleep 0.05; echo err $i >&2; sleep 0.05; done; exec sleep 600',
    )
    const entries: LogEntry[] = []
    const logs = containerLogs(config.dockerSocket, (reply) => {
      if (reply.type !== 'log-entries') return
      entries.push(...reply.entries)
      setImmediate(() => logs.receive({ type: 'log-next', id: reply.id }))
    })
    const lines = async (count: number) => {
      for (let i = 0; i < 300 && entries.length < count; i++) await delay(100)
      await delay(1000)
      return entries.map(({ source, text }) => `${source} ${text}`)
    }
    const run = [1, 2, 3, 4, 5].flatMap((i) => [
      `stdout out ${i}`,
      `stderr err ${i}`,
    ])
    try {
      logs.receive({ type: 'log-open', id: randomUUID(), container })
      assert.deepEqual(await lines(10), run)
      docker('restart', '-t', '0', container)
      assert.deepEqual(await lines(20), [...run, ...run])
    } finally {
      logs.close()
      docker('rm', '-f', container)
    }
  },
)
