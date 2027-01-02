import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { app } from './app.js'
import { pool } from './db.js'
import { publicOrigin } from './security.js'
import { registerRpc, acceptRpc } from './connector-rpc.js'
import { acceptLog } from './connector-logs.js'
import type { User } from './auth.js'

function fixture(t: TestContext) {
  const connector = randomUUID(),
    pm2 = randomUUID(),
    owner = randomUUID()
  const container = 'a'.repeat(64)
  const state = {
    user: {
      id: owner,
      username: 'operator',
      admin: false,
      capabilities: ['connectors.operate'],
    } as User,
    revoked: false,
    discovery: true,
    stale: false,
    present: true,
    assigned: false,
    capabilities: ['runtime', 'pm2', 'host-terminal'],
    onRpc: () => {},
    output: '2027-01-02T00:00:00Z private output',
  }
  const operations: any[] = []
  /** What a server that follows logs was asked. */
  const logs: any[] = []
  const metadata = () => ({
    id: connector,
    name: 'Host',
    host: 'production',
    seen: new Date().toISOString(),
    stale: state.stale,
    discovery: state.discovery,
    revoked: state.revoked,
    capabilities: state.capabilities,
  })
  t.mock.method(pool, 'query', async (sql: string, params: unknown[] = []) => {
    if (sql.includes('FROM sessions')) return { rows: [state.user] }
    if (sql.includes('FROM space_members')) return { rows: [] }
    if (sql.includes('FROM (SELECT')) {
      assert.match(sql, /WHERE connector_id=[$]1/)
      if (
        sql.includes('SELECT id FROM') ||
        sql.includes('SELECT container_id FROM') ||
        params.length === 3
      )
        assert.match(sql, /AND (?:container_id|id)=[$]2/)
      const isPm2 = sql.includes('FROM pm2_apps')
      const id = isPm2 ? pm2 : container
      const target = params.length === 3 ? params[1] : undefined
      const discovered = params.at(-1)
      const visible = state.assigned || discovered === true
      const row = isPm2
        ? {
            id: pm2,
            connector_id: connector,
            namespace: 'default',
            name: 'worker',
            present: state.present,
            stale: state.stale,
            project_slug: state.assigned ? 'alpha' : null,
            workers: [],
          }
        : {
            container_id: container,
            connector_id: connector,
            stale: state.stale,
            project: state.assigned ? 'alpha' : null,
            application: state.assigned ? 'web' : null,
            assignment: state.assigned ? 'manual' : null,
            data: { name: 'web' },
          }
      return {
        rows:
          params[0] === connector && visible && (!target || target === id)
            ? [row]
            : [],
      }
    }
    if (sql.includes('FROM connectors'))
      return {
        rows:
          !state.revoked && (!params.length || params[0] === connector)
            ? [metadata()]
            : [],
      }
    throw new Error('Unexpected query: ' + sql)
  })
  const socket = Object.assign(new EventEmitter(), {
    readyState: 1,
    send(data: string) {
      const message = JSON.parse(data)
      if (message.type !== 'operation') {
        logs.push(message)
        return
      }
      operations.push(message.operation)
      state.onRpc()
      const result =
        message.operation.action === 'logs'
          ? { output: state.output, unavailable: false }
          : message.operation.action === 'terminal-open'
            ? { session: owner }
            : message.operation.kind === 'pm2'
              ? { results: [{ id: 0, ok: true }] }
              : { ok: true }
      queueMicrotask(() => acceptRpc(connector, { id: message.id, result }))
    },
  })
  registerRpc(connector, socket as any)
  t.after(() => socket.emit('close'))
  const request = (path: string, body?: unknown) =>
    app.request(path, {
      method: body ? 'POST' : 'GET',
      headers: {
        origin: publicOrigin,
        cookie: 'session=test',
        'content-type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  const write = (...texts: string[]) =>
    acceptLog(socket as any, {
      type: 'log-entries',
      id: logs.findLast(({ type }) => type === 'log-open').id,
      entries: texts.map((text, i) => ({
        at: `2027-01-02T00:00:0${i}Z`,
        source: i % 2 ? 'stderr' : 'stdout',
        text,
      })),
    })
  return {
    state,
    connector,
    container,
    pm2,
    operations,
    logs,
    socket,
    write,
    request,
  }
}

test('connector workspace permission matrix keeps browsing, operation and host administration independent', async (t) => {
  const f = fixture(t)
  const base = '/connectors/' + f.connector
  for (const [admin, caps, metadata, browse, operate] of [
    [true, [], 200, 200, 200],
    [false, ['connectors.operate'], 200, 200, 200],
    [false, ['connectors.manage'], 200, 403, 403],
    [false, ['inventory.manage'], 200, 200, 403],
    [false, [], 403, 403, 403],
    [false, ['projects.manage'], 403, 403, 403],
  ] as const) {
    f.state.user.admin = admin
    f.state.user.capabilities = [...caps]
    assert.equal((await f.request('/connectors')).status, metadata)
    assert.equal((await f.request(base)).status, metadata)
    for (const [collection, id] of [
      ['containers', f.container],
      ['pm2', f.pm2],
    ]) {
      assert.equal((await f.request(base + '/' + collection)).status, browse)
      assert.equal(
        (
          await f.request(base + '/' + collection + '/' + id + '/operation', {
            action: 'restart',
          })
        ).status,
        operate,
      )
    }
    if (!admin && !caps.includes('connectors.manage' as never))
      assert.equal(
        (
          await f.request('/admin/connectors/' + f.connector + '/terminal', {
            action: 'terminal-open',
          })
        ).status,
        403,
      )
  }
})

test('resource lists and operations enforce connector identity, assignments, discovery and availability', async (t) => {
  const f = fixture(t)
  for (const [collection, id] of [
    ['containers', f.container],
    ['pm2', f.pm2],
  ]) {
    const base = '/connectors/' + f.connector + '/' + collection
    assert.equal(
      ((await (await f.request(base)).json()) as unknown[]).length,
      1,
    )
    f.state.discovery = false
    assert.deepEqual(await (await f.request(base)).json(), [])
    assert.equal(
      (await f.request(base + '/' + id + '/operation', { action: 'restart' }))
        .status,
      404,
    )
    f.state.assigned = true
    assert.equal(
      ((await (await f.request(base)).json()) as unknown[]).length,
      1,
    )
    assert.equal(
      (await f.request(base + '/' + id + '/operation', { action: 'restart' }))
        .status,
      200,
    )
    const otherId = collection === 'pm2' ? randomUUID() : 'b'.repeat(64)
    assert.equal(
      (await f.request(base + '/' + otherId + '/permissions')).status,
      404,
    )
    assert.equal(
      (
        await f.request(
          '/connectors/' +
            randomUUID() +
            '/' +
            collection +
            '/' +
            id +
            '/operation',
          { action: 'restart' },
        )
      ).status,
      404,
    )
    f.state.stale = true
    assert.equal(
      (await f.request(base + '/' + id + '/operation', { action: 'restart' }))
        .status,
      409,
    )
    f.state.stale = false
    const caps = f.state.capabilities
    f.state.capabilities = []
    assert.equal(
      (await f.request(base + '/' + id + '/operation', { action: 'restart' }))
        .status,
      409,
    )
    f.state.capabilities = caps
    f.state.revoked = true
    assert.equal((await f.request(base)).status, 404)
    f.state.revoked = false
    f.state.discovery = true
    f.state.assigned = false
  }
  f.state.present = false
  assert.equal(
    (
      await f.request(
        '/connectors/' + f.connector + '/pm2/' + f.pm2 + '/operation',
        { action: 'restart' },
      )
    ).status,
    409,
  )
})

test('inventory managers have read-only operation permissions; operators do not gain settings or host SSH', async (t) => {
  const f = fixture(t)
  const base = '/connectors/' + f.connector
  f.state.user.capabilities = ['inventory.manage']
  for (const [collection, id] of [
    ['containers', f.container],
    ['pm2', f.pm2],
  ]) {
    const response = await f.request(
      base + '/' + collection + '/' + id + '/permissions',
    )
    assert.equal(response.status, 200)
    assert.equal(((await response.json()) as { logs: boolean }).logs, false)
  }
  f.state.user.capabilities = ['connectors.operate']
  assert.equal(
    (
      await f.request('/admin/connectors/' + f.connector + '/terminal', {
        action: 'terminal-open',
      })
    ).status,
    403,
  )
  assert.equal(
    (
      await app.request('/admin/connectors/' + f.connector, {
        method: 'PUT',
        headers: {
          origin: publicOrigin,
          cookie: 'session=test',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ discovery: true, revoked: false }),
      })
    ).status,
    403,
  )
})

test('permission loss during RPC suppresses private output and closes newly opened terminals', async (t) => {
  const f = fixture(t)
  f.state.onRpc = () => {
    f.state.user.capabilities = []
  }
  const base = '/connectors/' + f.connector
  assert.equal(
    (
      await f.request(base + '/containers/' + f.container + '/operation', {
        action: 'terminal-open',
      })
    ).status,
    403,
  )
  assert.equal(f.operations.at(-1).action, 'terminal-close')
  assert.equal(f.operations.at(-1).owner, f.state.user.id)
  for (const [collection, id] of [
    ['containers', f.container],
    ['pm2', f.pm2],
  ]) {
    f.state.user.capabilities = ['connectors.operate']
    const response = await f.request(
      base + '/' + collection + '/' + id + '/logs',
    )
    const output = await response.text()
    assert.match(output, /event: unavailable/)
    assert.doesNotMatch(output, /private output/)
  }
})

/** The events of a log as they arrive. */
function events(response: Response) {
  const reader = response.body!.getReader()
  let text = ''
  return {
    cancel: () => reader.cancel(),
    async next() {
      while (!text.includes('\n\n')) {
        const { value, done } = await reader.read()
        if (done) return 'closed'
        text += new TextDecoder().decode(value)
      }
      const end = text.indexOf('\n\n')
      const event = text.slice(0, end)
      text = text.slice(end + 2)
      if (event.includes('event: ')) return /event: (.*)/.exec(event)![1]
      return JSON.parse(event.replace(/^data: /, '')).entries.map(
        (entry: { text: string }) => entry.text,
      )
    },
  }
}
const turn = () => new Promise((resolve) => setTimeout(resolve, 20))

test('a log is pushed by the server, one batch after the other', async (t) => {
  const f = fixture(t)
  f.state.capabilities.push('logs-follow-v1')
  const path = `/connectors/${f.connector}/containers/${f.container}/logs`
  assert.equal((await f.request(path + '?since=1;x')).status, 400)
  const log = events(await f.request(path + '?since=1798848000.000000001'))
  await turn()
  assert.equal(f.logs[0].type, 'log-open')
  assert.equal(f.logs[0].container, f.container)
  assert.equal(f.logs[0].since, '1798848000.000000001')
  f.write()
  assert.deepEqual(await log.next(), [])
  await turn()
  assert.equal(f.logs.at(-1).type, 'log-next')
  f.write('one', 'two')
  assert.deepEqual(await log.next(), ['one', 'two'])
  // Nobody asks the server for the log while nothing is written.
  assert.deepEqual(f.operations, [])
  // Another server cannot write into it.
  acceptLog({} as any, {
    type: 'log-entries',
    id: f.logs[0].id,
    entries: [{ at: '2027-01-02T00:00:00Z', text: 'forged' }],
  })
  f.socket.emit('close')
  assert.equal(await log.next(), 'unavailable')
  assert.equal(await log.next(), 'closed')
})

test('a log ends with the access to it, also while nothing is written', async (t) => {
  const f = fixture(t)
  f.state.capabilities.push('logs-follow-v1')
  const path = `/connectors/${f.connector}/containers/${f.container}/logs`
  for (const quiet of [false, true]) {
    f.state.user.capabilities = ['connectors.operate']
    const log = events(await f.request(path))
    await turn()
    f.write()
    await log.next()
    await turn()
    f.state.user.capabilities = []
    if (!quiet) f.write('private output')
    assert.equal(await log.next(), 'unavailable')
    await turn()
    assert.equal(f.logs.at(-1).type, 'log-close')
    assert.equal((await f.request(path)).status, 403)
  }
  // One that the browser closes is closed on the server too.
  f.state.user.capabilities = ['connectors.operate']
  const log = events(await f.request(path))
  await turn()
  f.write()
  await log.next()
  await log.cancel()
  await turn()
  assert.equal(f.logs.at(-1).type, 'log-close')
})

test('a server from before this only adds to the log as well', async (t) => {
  const f = fixture(t)
  const line = (second: number, text: string) =>
    `2027-01-02T00:00:0${second}.000000001Z ${text}`
  // Its two outputs come apart, and the first line is cut.
  f.state.output = [
    '00001Z cut',
    line(2, 'out 2'),
    line(4, 'out 4'),
    line(1, 'error 1'),
    line(3, 'error 3'),
  ].join('\n')
  const log = events(
    await f.request(
      `/connectors/${f.connector}/containers/${f.container}/logs`,
    ),
  )
  assert.deepEqual(await log.next(), ['error 1', 'out 2', 'error 3', 'out 4'])
  f.state.output = [
    line(1, 'error 1'),
    line(3, 'error 3'),
    line(5, 'error 5'),
    line(2, 'out 2'),
    line(4, 'out 4'),
  ].join('\n')
  assert.deepEqual(await log.next(), ['error 5'])
  await log.cancel()
})
