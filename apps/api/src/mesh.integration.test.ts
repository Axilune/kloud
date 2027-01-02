import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import type { MeshState } from '@kloud/protocol/mesh'

const key = (letter: string) => `${letter.repeat(42)}A=`

test(
  'private network: permissions, sharing, remote domains and release switching',
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL })
    const schema = `mesh_${randomUUID().replaceAll('-', '')}`
    await db.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', `-c search_path=${schema}`)
    process.env.DATABASE_URL = url.href
    process.env.PLATFORM_ENCRYPTION_KEY = 'ab'.repeat(32)
    const { pool } = await import('./db.js'),
      { migrate } = await import('./migrate.js'),
      { app } = await import('./app.js'),
      { meshApplied } = await import('./mesh.js'),
      { digest, token, publicOrigin } = await import('./security.js')
    const admin = randomUUID(),
      member = randomUUID(),
      vps = randomUUID(),
      home = randomUUID(),
      sessions = { admin: token(), member: token() },
      credentials = { [vps]: token(), [home]: token() }
    const request = (
      path: string,
      method = 'GET',
      body?: unknown,
      actor: keyof typeof sessions = 'admin',
    ) =>
      app.request(path, {
        method,
        headers: {
          origin: publicOrigin,
          cookie: `session=${sessions[actor]}`,
          'content-type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    const sync = async (id: string, report = {}) => {
      const response = await app.request('/connectors/mesh/sync', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${credentials[id]}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          public_key: key(id === vps ? 'v' : 'h'),
          applied: null,
          error: null,
          handshakes: {},
          services: {},
          ...report,
        }),
      })
      assert.equal(response.status, 200)
      return (await response.json()) as MeshState
    }
    try {
      await migrate()
      await pool.query(
        "INSERT INTO users(id,username,admin) VALUES($1,'admin',true),($2,'member',false)",
        [admin, member],
      )
      for (const [actor, user] of [
        ['admin', admin],
        ['member', member],
      ] as const)
        await pool.query(
          "INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,now()+interval '1 day')",
          [digest(sessions[actor]), user],
        )
      await pool.query(
        "INSERT INTO projects(slug,name) VALUES('demo','Demo'); INSERT INTO services(project_slug,slug,name,type) VALUES('demo','web','Web','application')",
      )
      for (const id of [vps, home])
        await pool.query(
          "INSERT INTO connectors(id,name,token,host,seen,capabilities) VALUES($1::uuid,$1::text,$2,'h',now(),'{proxy,deploy,static-v1,mesh-v1}')",
          [id, digest(credentials[id]!)],
        )
      await pool.query(
        'INSERT INTO inventory(connector_id,container_id,data) VALUES($1,$2,$3)',
        [
          home,
          'a'.repeat(64),
          {
            id: 'a'.repeat(64),
            name: 'web-1',
            project: 'demo',
            application: 'web',
            state: 'running',
          },
        ],
      )
      assert.equal(
        (await request('/mesh', 'GET', undefined, 'member')).status,
        403,
      )
      assert.equal(
        (
          await request(
            `/mesh/nodes/${vps}`,
            'PUT',
            { endpoint: null },
            'member',
          )
        ).status,
        403,
      )
      assert.equal(
        (await app.request('/connectors/mesh/sync', { method: 'POST' })).status,
        401,
      )
      // A server stays out until an administrator adds it.
      assert.equal((await sync(home)).node, null)
      const domain = {
        connector_id: vps,
        target_connector: home,
        config: { hostname: 'web.example.com', port: 80, container: 'web-1' },
      }
      const domains = '/projects/demo/services/web/domains'
      assert.equal((await request(domains, 'POST', domain)).status, 409)

      assert.equal(
        (
          await request(`/mesh/nodes/${vps}`, 'PUT', {
            endpoint: '203.0.113.5',
          })
        ).status,
        200,
      )
      assert.equal(
        (await request(`/mesh/nodes/${home}`, 'PUT', { endpoint: null }))
          .status,
        200,
      )
      // One that only dials out may still get its own visitors, until it says so.
      const visitors = async () =>
        ((await (await request('/mesh')).json()) as any).nodes.find(
          (node: any) => node.id === home,
        ).visitors
      assert.equal(await visitors(), false)
      for (const [body, expected] of [
        [{ endpoint: null, visitors: true }, true],
        [{ endpoint: null }, true],
        [{ endpoint: null, visitors: false }, false],
      ] as const) {
        assert.equal(
          (await request(`/mesh/nodes/${home}`, 'PUT', body)).status,
          200,
        )
        assert.equal(await visitors(), expected)
      }
      await sync(vps)
      const atHome = await sync(home)
      assert.equal(atHome.node?.listen_port, null)
      assert.equal(atHome.peers[0]?.endpoint, '203.0.113.5:51820')

      // Storage on the home network becomes available on the other server only.
      const storage = {
        name: 'Storage',
        connector_id: home,
        port: 9000,
        target: { kind: 'address', host: '192.168.1.20', port: 9000 },
      }
      assert.equal(
        (await request('/mesh/services', 'POST', storage)).status,
        201,
      )
      assert.equal(
        (await request('/mesh/services', 'POST', storage)).status,
        409,
      )
      assert.deepEqual((await sync(vps)).listen, [
        { port: 9000, address: '100.127.0.2', protocol: 'tcp' },
      ])
      assert.equal((await sync(home)).serve[0]?.host, '192.168.1.20')

      assert.equal((await request(domains, 'POST', domain)).status, 201)
      const proxy = await app.request('/connectors/platform/proxy', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${credentials[vps]}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ applied: null, error: null }),
      })
      const [route] = ((await proxy.json()) as any).routes
      assert.equal(route.mesh_port, 30000)
      assert.ok((await sync(vps)).listen.some((item) => item.port === 30000))
      const served = await sync(home)
      const rule = served.serve.find((item) => item.port === 30000)
      assert.equal(rule?.container, 'web-1')
      // Only the proxy server may use a route port, not containers at home.
      assert.equal(rule?.local, false)
      assert.equal(await meshApplied(pool, home), false)
      await sync(home, { applied: served.desired })
      assert.equal(await meshApplied(pool, home), true)
      // A new release is not confirmed until this server forwards to it.
      await pool.query(
        `UPDATE service_domains SET config=jsonb_set(config,'{container}','"web-2"')`,
      )
      assert.equal(await meshApplied(pool, home), false)

      assert.equal((await request(`/mesh/nodes/${home}`, 'DELETE')).status, 409)

      // A laptop connects through the server with a public address.
      const laptop = { name: 'Laptop', entry_connector: vps }
      assert.equal(
        (await request('/mesh/devices', 'POST', laptop, 'member')).status,
        403,
      )
      assert.equal(
        (
          await request('/mesh/devices', 'POST', {
            ...laptop,
            entry_connector: home,
          })
        ).status,
        409,
      )
      const device = (await (
        await request('/mesh/devices', 'POST', laptop)
      ).json()) as { id: string; config: string }
      assert.match(device.config, /Address = 100\.127\.250\.0\/32\n/)
      assert.match(device.config, /Endpoint = 203\.0\.113\.5:51820\n/)
      assert.match(device.config, /AllowedIPs = 100\.127\.0\.0\/16\n/)
      const secret = /PrivateKey = (.*)/.exec(device.config)![1]!
      assert.equal(Buffer.from(secret, 'base64').length, 32)
      assert.ok(!(await (await request('/mesh')).text()).includes(secret))
      const entryPeers = (await sync(vps)).peers
      assert.deepEqual(entryPeers.at(-1)!.allowed_ips, ['100.127.250.0'])
      // Other servers reach the device through that same server.
      assert.deepEqual((await sync(home)).peers[0]!.allowed_ips.slice(-1), [
        '100.127.250.0',
      ])
      assert.equal(
        (await request(`/mesh/nodes/${vps}`, 'PUT', { endpoint: null })).status,
        409,
      )

      // The dashboard's private address becomes a valid place to sign in.
      const fromLaptop = () =>
        app.request('/mesh/services/' + randomUUID(), {
          method: 'DELETE',
          headers: {
            origin: 'http://100.127.0.1:8080',
            cookie: `session=${sessions.admin}`,
          },
        })
      assert.equal((await fromLaptop()).status, 403)
      const shared = (await (
        await request('/mesh/services', 'POST', {
          name: 'Kloud dashboard',
          connector_id: vps,
          port: 8080,
          target: { kind: 'dashboard', port: 8080 },
        })
      ).json()) as { id: string }
      assert.equal((await sync(vps)).serve.at(-1)?.dashboard, true)
      assert.equal((await fromLaptop()).status, 200)
      await request(`/mesh/services/${shared.id}`, 'DELETE')
      assert.equal((await fromLaptop()).status, 403)

      await request(`/mesh/devices/${device.id}`, 'DELETE')
      assert.ok(
        !(await sync(vps)).peers.some((peer) =>
          peer.allowed_ips.includes('100.127.250.0'),
        ),
      )
      const [saved] = (await (await request(domains)).json()) as any[]
      assert.equal(saved.target_connector, home)
      await request(`${domains}/${saved.id}`, 'DELETE')
      const { services } = (await (await request('/mesh')).json()) as any
      await request(`/mesh/services/${services[0].id}`, 'DELETE')
      assert.equal((await request(`/mesh/nodes/${home}`, 'DELETE')).status, 200)
      assert.equal((await sync(home)).node, null)
    } finally {
      await pool.end()
      await db.query(`DROP SCHEMA ${schema} CASCADE`)
      await db.end()
    }
  },
)
