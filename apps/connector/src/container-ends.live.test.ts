/** What is kept of real containers that stop. Needs Docker. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { watchEnds, type ContainerEnd } from './container-ends.js'
import { readConfig } from './config.js'

const docker = (...args: string[]) =>
  execFileSync('docker', args, { encoding: 'utf8' }).trim()
test(
  'the last lines stay after a container crashes or is removed',
  { skip: !process.env.KLOUD_LIVE_ENDS, timeout: 120000 },
  async () => {
    const config = readConfig({
      API_URL: 'https://test.example',
      CONNECTOR_TOKEN: 'x'.repeat(43),
    })
    const mark = randomUUID().slice(0, 8)
    const made: string[] = []
    const run = (name: string, script: string, ...more: string[]) => {
      const id = docker(
        'run',
        '-d',
        '--name',
        `kloud-ends-${mark}-${name}`,
        '--label',
        `kloud.project=ends-${mark}`,
        '--label',
        `kloud.application=${name}`,
        ...more,
        'alpine',
        'sh',
        '-c',
        script,
      )
      made.push(id)
      return id
    }
    const ends: ContainerEnd[] = []
    const stop = new AbortController()
    const until = async (id: string, count = 1) => {
      for (let i = 0; i < 200; i++) {
        const found = ends.filter((item) => item.container === id)
        if (found.length >= count) return found.at(-1)!
        await delay(100)
      }
      throw new Error('It was not reported')
    }
    try {
      const early = run('early', 'echo before anyone looked; exit 4')
      docker('wait', early)
      const gone = run(
        'gone',
        'trap "echo bye; exit 0" TERM; echo hello; while :; do sleep 0.1; done',
      )
      const watching = watchEnds(config, stop.signal, (end) => ends.push(end))
      const first = await until(early)
      assert.equal(first.exit_code, 4)
      assert.equal(first.asked, null)
      assert.match(first.output!, /before anyone looked/)

      await delay(1500)
      // What a deployment does with the version before it.
      docker('stop', gone)
      docker('rm', gone)
      const replaced = await until(gone)
      assert.equal(replaced.asked, true)
      assert.equal(replaced.exit_code, 0)
      assert.match(replaced.output!, /hello\n.*bye\n$/)
      assert.equal(replaced.application, 'gone')

      const crash = run('crash', 'sleep 1; echo it broke >&2; exit 3', '--rm')
      const broken = await until(crash)
      assert.equal(broken.exit_code, 3)
      assert.equal(broken.asked, false)
      assert.match(broken.output!, /it broke/)

      const full = run(
        'full',
        'sleep 1; echo filling; tail /dev/zero',
        '--memory',
        '20m',
        '--memory-swap',
        '20m',
      )
      const killed = await until(full)
      assert.equal(killed.out_of_memory, true)
      assert.match(killed.output!, /filling/)

      const again = run(
        'again',
        'echo run $(cat /n 2>/dev/null); echo x >> /n; sleep 1; exit 1',
        '--restart',
        'on-failure:2',
      )
      const last = await until(again, 2)
      // Each time only what that run wrote.
      assert.equal(last.output!.split('\n').filter(Boolean).length, 1)
      stop.abort()
      await watching
    } finally {
      stop.abort()
      for (const id of made)
        try {
          docker('rm', '-f', id)
        } catch {
          /* Already gone. */
        }
    }
  },
)
