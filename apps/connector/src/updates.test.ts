import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  connectorUpdater,
  runningVersion,
  updateConfig,
  updateReason,
} from './updates.js'
import {
  connectorStatusSchema,
  connectorUpdateSchema,
} from '@kloud/protocol/connector'

const release = { version: 'v1.2.3', revision: 'a'.repeat(40) }
test('trusted update configuration rejects remote command text and bounds scheduling', () => {
  assert.equal(updateConfig({}).enabled, false)
  assert.equal(
    updateConfig({ CONNECTOR_UPDATE_COMMAND: '/opt/kloud/update' }).enabled,
    true,
  )
  assert.equal(
    updateConfig({
      CONNECTOR_UPDATE_COMMAND: '/opt/kloud/update',
      CONNECTOR_AUTO_UPDATE: 'false',
    }).enabled,
    false,
  )
  for (const env of [
    { CONNECTOR_UPDATE_COMMAND: 'curl example.com | sh' },
    { CONNECTOR_AUTO_UPDATE: 'true' },
    { CONNECTOR_UPDATE_INTERVAL_MS: '10' },
    { CONNECTOR_UPDATE_INTERVAL_MS: '86400001' },
  ])
    assert.throws(() => updateConfig(env))
  assert.equal(
    updateConfig({
      CONNECTOR_UPDATE_COMMAND: '/opt/kloud/update',
      CONNECTOR_AUTO_UPDATE: 'true',
    }).enabled,
    true,
  )
  assert.throws(() =>
    connectorUpdateSchema.parse({
      kind: 'connector-update',
      action: 'check',
      command: '/bin/sh',
    }),
  )
})

test('running build reports version/revision and normalizes missing or invalid revisions', () => {
  assert.deepEqual(
    runningVersion({
      CONNECTOR_VERSION: 'v2',
      CONNECTOR_REVISION: 'f'.repeat(40),
    }),
    { version: '2', revision: 'f'.repeat(40) },
  )
  assert.equal(
    runningVersion({ CONNECTOR_REVISION: '<script>' }).revision,
    'unknown',
  )
  assert.equal(runningVersion({}).version, '0.1.0-source')
})

test('update checks serialize, preserve actual running version, and mask executable failures', async () => {
  const abort = new AbortController()
  let calls = 0,
    complete!: () => void
  const worker = connectorUpdater(
    abort.signal,
    { command: '/trusted/update', enabled: false, interval: 60000 },
    async (command) => {
      assert.equal(command, '/trusted/update')
      calls++
      await new Promise<void>((resolve) => {
        complete = resolve
      })
    },
    release,
  )
  try {
    const check = worker.check()
    await worker.check()
    assert.equal(calls, 1)
    assert.equal(worker.snapshot().updater.state, 'checking')
    complete()
    await check
    const snapshot = connectorStatusSchema.parse(worker.snapshot())
    assert.equal(snapshot.updater.state, 'idle')
    assert.ok(snapshot.updater.completed_at)
    assert.equal(snapshot.revision, release.revision)
    worker.execute({
      kind: 'connector-update',
      action: 'configure',
      enabled: true,
    })
    assert.equal(worker.snapshot().updater.enabled, true)
    const failing = connectorUpdater(
      abort.signal,
      { command: '/trusted/update', enabled: false, interval: 60000 },
      async () => {
        throw new Error('secret-token')
      },
      release,
    )
    await failing.check()
    assert.equal(failing.snapshot().updater.state, 'failed')
    assert.ok(!JSON.stringify(failing.snapshot()).includes('secret-token'))
    const disabled = connectorUpdater(
      abort.signal,
      { command: undefined, enabled: false, interval: 60000 },
      undefined,
      release,
    )
    assert.throws(() => disabled.configure(true))
    await assert.rejects(disabled.check(), /not configured/)
  } finally {
    abort.abort()
  }
})

test('a failed update says why, and only in the words of our own script', () => {
  const docker = 'Unable to find image\nError response from daemon: denied\n'
  assert.equal(
    updateReason({ code: 125 }, docker, true),
    'The update did not start: Error response from daemon: denied',
  )
  assert.ok(
    !updateReason({ code: 1 }, 'secret-token', false).includes('secret'),
  )
  assert.match(updateReason({ code: 'ENOENT' }, '', true), /no update script/)
  assert.ok(updateReason({ code: 1 }, 'x'.repeat(999), true).length <= 200)
})

test('automatic policy schedules checks and can be disabled without stopping reporting', async () => {
  const abort = new AbortController()
  let calls = 0
  const worker = connectorUpdater(
    abort.signal,
    { command: '/trusted/update', enabled: true, interval: 10 },
    async () => {
      calls++
    },
    release,
  )
  try {
    await new Promise((resolve) => setTimeout(resolve, 35))
    assert.ok(calls > 0)
    worker.configure(false)
    const before = calls
    await new Promise((resolve) => setTimeout(resolve, 25))
    assert.equal(calls, before)
    assert.equal(worker.snapshot().version, release.version)
  } finally {
    abort.abort()
  }
})

test('servers follow the release of the dashboard, and a refused one is not tried again', async () => {
  const abort = new AbortController()
  const calls: string[][] = []
  const worker = connectorUpdater(
    abort.signal,
    { command: '/app/scripts/kloud-update.sh', enabled: true, interval: 60000 },
    async (_command, _signal, args) => {
      calls.push(args)
      return args[0] === 'status' ? '1.3.0 back It did not start.' : ''
    },
    { version: '1.2.3', revision: 'a'.repeat(40) },
  )
  try {
    worker.follow('1.2.3')
    await worker.check()
    assert.ok(!calls.some(([kind]) => kind === 'start'))
    worker.follow('1.3.0')
    await worker.check()
    assert.deepEqual(
      calls.find(([kind]) => kind === 'start'),
      ['start', '1.3.0'],
    )
    assert.equal(worker.snapshot().updater.state, 'failed')
    assert.equal(
      worker.snapshot().updater.error,
      'Version 1.3.0: It did not start.',
    )
  } finally {
    abort.abort()
  }
})
