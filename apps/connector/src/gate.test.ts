import assert from 'node:assert/strict'
import { scryptSync } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import type { Gate } from '@kloud/protocol/gate'
import { domainSchema } from '@kloud/protocol/platform'
import { createGate, safeNext } from './gate-node.js'
import { renderNginx } from './proxy.js'

const hash = (password: string) => {
  const salt = Buffer.alloc(16, 1)
  return `scrypt:16384:8:1:${salt.toString('base64url')}:${scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 }).toString('base64url')}`
}
const host = 'app.example.com'
const gate = (changes: Partial<Gate> = {}): Gate => ({
  mode: 'form',
  logins: [{ username: 'alex', hash: hash('correct horse') }],
  open: [],
  secret: Buffer.alloc(32, 2).toString('base64url'),
  ...changes,
})

test('logs in with the page or the browser prompt, and limits wrong tries', async (t) => {
  let time = Date.now()
  const checks = createGate(() => time)
  await new Promise<void>((resolve) => checks.server.listen(0, resolve))
  t.after(() => checks.server.close())
  const url = `http://127.0.0.1:${(checks.server.address() as AddressInfo).port}`
  const ask = (
    path: string,
    headers: Record<string, string> = {},
    body?: string,
  ) =>
    fetch(url + path, {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'manual',
      body,
      headers: {
        'x-gate-host': host,
        'x-gate-ip': '203.0.113.1',
        ...headers,
      },
    })
  const check = async (headers: Record<string, string> = {}) =>
    (await ask('/__kloud/check', { 'x-gate-ask': 'check', ...headers })).status
  const login = (password: string, next = '/', headers = {}) =>
    ask(
      '/__kloud/login',
      {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'text/html',
        ...headers,
      },
      new URLSearchParams({ username: 'alex', password, next }).toString(),
    )

  // Nothing is known about this name yet.
  assert.equal(await check(), 503)
  checks.use(new Map([[host, gate()]]))
  assert.equal(await check(), 401)
  const page = await ask('/', {
    accept: 'text/html',
    'x-gate-uri': '/a?b="><script>',
    'x-gate-method': 'GET',
  })
  assert.equal(page.status, 401)
  assert.ok(!(await page.text()).includes('<script>'))
  assert.equal((await login('wrong password')).status, 401)
  assert.equal(
    (await login('correct horse', '/', { origin: 'https://evil.example' }))
      .status,
    403,
  )
  const done = await login('correct horse', '/a?b=1')
  assert.equal(done.status, 303)
  assert.equal(done.headers.get('location'), '/a?b=1')
  const cookie = done.headers.get('set-cookie')!
  assert.match(cookie, /^__Host-.*Secure; HttpOnly; SameSite=Lax/)
  const value = cookie.split(';')[0]!
  assert.equal(await check({ cookie: `other=1; ${value}` }), 204)
  assert.equal(await check({ cookie: value.slice(0, -2) + 'AA' }), 401)
  // The cookie of one name is worth nothing for another.
  checks.use(
    new Map([
      [host, gate()],
      ['two.example.com', gate()],
    ]),
  )
  assert.equal(
    await check({ cookie: value, 'x-gate-host': 'two.example.com' }),
    401,
  )
  // A new password ends the old logins.
  const changed = gate({
    logins: [{ username: 'alex', hash: hash('another one') }],
  })
  checks.use(new Map([[host, changed]]))
  assert.equal(await check({ cookie: value }), 401)
  checks.use(new Map([[host, gate()]]))
  time += 31 * 24 * 60 * 60 * 1000
  assert.equal(await check({ cookie: value }), 401)

  for (let i = 0; i < 10; i++) await login('wrong password')
  assert.equal((await login('correct horse')).status, 429)
  assert.equal(
    (await login('correct horse', '/', { 'x-gate-ip': '203.0.113.2' })).status,
    303,
  )
  time += 11 * 60 * 1000
  assert.equal((await login('correct horse')).status, 303)

  checks.use(
    new Map([
      [
        host,
        gate({
          mode: 'basic',
          logins: [{ username: '', hash: hash('shared one') }],
        }),
      ],
    ]),
  )
  const basic = (text: string) => ({
    authorization: `Basic ${Buffer.from(text).toString('base64')}`,
  })
  assert.equal(await check(), 401)
  assert.equal(await check(basic('anyone:shared one')), 204)
  assert.equal(await check(basic('anyone:wrong one')), 401)
})

test('only leads to pages of the same address', () => {
  assert.equal(safeNext('/a?b=1', host), '/a?b=1')
  for (const bad of [
    '//evil.example',
    '/\\evil.example',
    'https://evil.example/',
    'javascript:alert(1)',
    '/.//evil.example',
    '/__kloud/logout',
    null,
  ])
    assert.equal(safeNext(bad, host), '/', String(bad))
})

test('NGINX asks for the login everywhere except on open paths', () => {
  const route = (path: string, certificate = true) => ({
    address: '172.20.0.2',
    certificate,
    config: domainSchema.parse({
      hostname: host,
      path,
      port: 80,
      container: 'web',
      https: true,
      redirect: false,
    }),
    gate: {
      address: '172.30.0.2',
      mode: 'form' as const,
      open: ['/api/hook'],
    },
  })
  const config = renderNginx([route('/'), route('/api')], 'a'.repeat(64))
  const places = [
    ...config.matchAll(/location (\S+(?: \S+)?) \{ ([^\n]*)/g),
  ].map(
    ([, where, text]) => [where!, text!.startsWith('auth_request')] as const,
  )
  const asks = new Map(places)
  assert.equal(asks.get('/'), true)
  assert.equal(asks.get('/api'), true)
  assert.equal(asks.get('= /api/hook'), false)
  assert.equal(asks.get('/api/hook/'), false)
  assert.ok(config.includes('return 308 https://$host$request_uri'))
  // Nothing is readable before there is a certificate.
  const waiting = renderNginx([route('/', false)], 'a'.repeat(64))
  assert.ok(!waiting.includes('172.20.0.2'))
})
