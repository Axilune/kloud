import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import type { MeshState } from '@kloud/protocol/mesh'

test(
  'tunnels reach their servers, refuse conflicts, and never hold up a release',
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const root = new pg.Pool({
      connectionString: process.env.TEST_DATABASE_URL,
    })
    const schema = `tunnels_${randomUUID().replaceAll('-', '')}`
    await root.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', `-c search_path=${schema}`)
    process.env.DATABASE_URL = url.href
    process.env.PLATFORM_ENCRYPTION_KEY = 'ab'.repeat(32)
    const { pool } = await import('./db.js')
    const { migrate } = await import('./migrate.js')
    const { app } = await import('./app.js')
    const { digest, token, publicOrigin } = await import('./security.js')
    const { meshApplied } = await import('./mesh.js')
    const { routesHash } = await import('./rollout-api.js')
    const admin = randomUUID(),
      member = randomUUID(),
      vps = randomUUID(),
      home = randomUUID()
    const sessions = [token(), token()],
      credentials = { [vps]: token(), [home]: token() }
    const call = (
      path: string,
      method = 'GET',
      body?: unknown,
      actor = 0,
    ): Promise<Response> =>
      Promise.resolve(
        app.request(path, {
          method,
          headers: {
            origin: publicOrigin,
            cookie: `session=${sessions[actor]}`,
            'content-type': 'application/json',
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      )
    const worker = async (id: string, path: string, body: unknown) => {
      const response = await app.request(path, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${credentials[id]}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      })
      assert.equal(response.status, 200, await response.clone().text())
      return (await response.json()) as any
    }
    const sync = (id: string, report = {}): Promise<MeshState> =>
      worker(id, '/connectors/mesh/sync', {
        public_key: `${(id === vps ? 'v' : 'h').repeat(43)}=`,
        applied: null,
        error: null,
        handshakes: {},
        services: {},
        ...report,
      })
    const tunnel = (entry: object, extra = {}) => ({
      name: 'Minecraft',
      connector_id: home,
      entry_connector: vps,
      target: { kind: 'server', port: 25565 },
      entry,
      ...extra,
    })
    try {
      await migrate()
      await migrate()
      await pool.query(
        "INSERT INTO users(id,username,admin) VALUES($1,'admin',true),($2,'member',false)",
        [admin, member],
      )
      for (const [i, id] of [admin, member].entries())
        await pool.query(
          "INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,now()+interval '1 hour')",
          [digest(sessions[i]!), id],
        )
      for (const [id, name] of [
        [vps, 'vps'],
        [home, 'home'],
      ])
        await pool.query(
          "INSERT INTO connectors(id,name,token,capabilities) VALUES($1,$2,$3,ARRAY['mesh-v1','proxy','static-v1'])",
          [id, name, digest(credentials[id!]!)],
        )
      const java = tunnel({ kind: 'port', protocol: 'tcp', port: 25565 })
      assert.equal((await call('/tunnels', 'POST', java, 1)).status, 403)
      // Where visitors arrive has to be in the network. The server that runs
      // it joins by itself, without opening a port.
      assert.equal((await call('/tunnels', 'POST', java)).status, 409)
      // Within one server nothing has to be set up first.
      const alone = await call(
        '/tunnels',
        'POST',
        tunnel(
          { kind: 'domain', hostname: 'api.example.com', https: true },
          { entry_connector: home, target: { kind: 'server', port: 3000 } },
        ),
      )
      assert.equal(alone.status, 201, await alone.clone().text())
      const lone = ((await alone.json()) as { id: string }).id
      const own = await sync(home)
      assert.equal(own.node?.listen_port, null)
      assert.deepEqual(
        own.serve.map((item) => [item.key, item.gateway, item.local]),
        [[lone, true, true]],
      )
      // A DNS record needs the right to open things and a known address.
      const zone = { zone: randomUUID() }
      assert.equal(
        (await call(`/tunnels/${lone}/dns`, 'POST', zone, 1)).status,
        403,
      )
      assert.equal(
        (await call(`/tunnels/${lone}/dns`, 'POST', zone)).status,
        409,
      )
      await call(`/tunnels/${lone}`, 'DELETE')
      await call(`/mesh/nodes/${vps}`, 'PUT', { endpoint: '203.0.113.5' })
      await call(`/mesh/nodes/${home}`, 'PUT', { endpoint: null })
      await sync(vps)
      await sync(home)
      const made = await call('/tunnels', 'POST', java)
      assert.equal(made.status, 201, await made.clone().text())
      const { id } = (await made.json()) as { id: string }
      assert.equal((await call('/tunnels', 'POST', java)).status, 409)
      for (const [entry, extra] of [
        [{ kind: 'port', protocol: 'tcp', port: 443 }, {}],
        [{ kind: 'port', protocol: 'tcp', port: 22 }, {}],
        [
          { kind: 'port', protocol: 'udp', port: 5000, proxy_protocol: true },
          {},
        ],
      ] as const)
        assert.equal(
          (await call('/tunnels', 'POST', tunnel(entry, extra))).status,
          400,
        )
      // The same number is free for the other protocol, on the same server.
      assert.equal(
        (
          await call(
            '/tunnels',
            'POST',
            tunnel(
              { kind: 'port', protocol: 'udp', port: 25565 },
              { connector_id: vps },
            ),
          )
        ).status,
        201,
      )
      const public_ = await sync(vps),
        private_ = await sync(home)
      assert.deepEqual(
        public_.publish.map(({ protocol, port }) => [protocol, port]).sort(),
        [
          ['tcp', 25565],
          ['udp', 25565],
        ],
      )
      assert.deepEqual(private_.publish, [])
      const [served] = private_.serve
      assert.deepEqual(
        [served?.key, served?.gateway, served?.local, served?.protocol],
        [id, true, false, 'tcp'],
      )
      assert.ok(public_.listen.some((item) => item.port === served!.port))
      assert.equal(public_.serve[0]?.local, true)

      const media = tunnel({ kind: 'domain', hostname: 'media.example.com' })
      assert.equal((await call('/tunnels', 'POST', media)).status, 201)
      assert.equal((await call('/tunnels', 'POST', media)).status, 409)
      const proxy = await worker(vps, '/connectors/platform/proxy', {
        applied: null,
        error: null,
      })
      assert.equal(proxy.routes[0].external, true)
      assert.equal(proxy.routes[0].config.https, true)
      // Releases wait for this exact value, so both must agree.
      assert.equal(await routesHash(pool, vps), proxy.desired)

      const { desired } = await sync(home)
      await sync(home, {
        applied: desired,
        services: { [id]: 'Container is not running' },
      })
      assert.equal(await meshApplied(pool, home), true)
      await sync(vps, { ports: { [id]: 'Port 25565 is already in use' } })
      const view = (await (await call('/mesh')).json()) as any
      const shown = view.tunnels.find((item: any) => item.id === id)
      assert.equal(shown.error, 'Container is not running')
      assert.equal(shown.public_address, '203.0.113.5')
      assert.equal(shown.open, false)

      assert.equal((await call(`/mesh/nodes/${vps}`, 'DELETE')).status, 409)
      assert.equal(
        (await call(`/tunnels/${id}`, 'DELETE', undefined, 1)).status,
        403,
      )
      assert.equal((await call(`/tunnels/${id}`, 'DELETE')).status, 200)
      assert.ok(!(await sync(vps)).publish.some((item) => item.key === id))
    } finally {
      await pool.end()
      await root.query(`DROP SCHEMA ${schema} CASCADE`)
      await root.end()
    }
  },
)
