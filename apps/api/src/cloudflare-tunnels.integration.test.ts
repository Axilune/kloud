import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import type { CloudflareState } from '@kloud/protocol/cloudflare'

test(
  'Cloudflare Tunnels: permissions, routes, conflicts, release checks and cleanup',
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL })
    const schema = `cf_${randomUUID().replaceAll('-', '')}`
    await db.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', `-c search_path=${schema}`)
    process.env.DATABASE_URL = url.href
    process.env.PLATFORM_ENCRYPTION_KEY = 'ab'.repeat(32)
    process.env.DNS_ENCRYPTION_KEY = '12'.repeat(32)
    const { pool } = await import('./db.js'),
      { migrate } = await import('./migrate.js'),
      { app } = await import('./app.js'),
      { cloudflareApplied, sweepCloudflare } =
        await import('./cloudflare-tunnels.js'),
      { encryptDnsToken } = await import('./dns-provider.js'),
      { digest, token, publicOrigin } = await import('./security.js')
    const zoneId = '1'.repeat(32),
      external = randomUUID()
    const cloudflare = {
      allowed: true,
      down: false,
      created: 0,
      deleted: 0,
      ingress: [] as { hostname?: string; service: string }[],
      records: [
        {
          id: 'e'.repeat(32),
          type: 'A',
          name: 'taken.example.com',
          content: '192.0.2.1',
          ttl: 1,
        },
      ] as any[],
    }
    const originalFetch = globalThis.fetch
    globalThis.fetch = async (input, init) => {
      const { origin, pathname } = new URL(String(input)),
        method = init?.method ?? 'GET'
      assert.equal(origin, 'https://api.cloudflare.com')
      const ok = (result: unknown) =>
        Response.json({
          success: true,
          result,
          result_info: { total_pages: 1 },
        })
      if (cloudflare.down) return Response.json({}, { status: 500 })
      if (pathname.includes('/cfd_tunnel')) {
        if (!cloudflare.allowed)
          return Response.json({ success: false }, { status: 403 })
        assert.ok(pathname.startsWith('/client/v4/accounts/acct/cfd_tunnel'))
        const body = init?.body ? JSON.parse(String(init.body)) : undefined
        if (method === 'POST') {
          assert.equal(body.config_src, 'cloudflare')
          cloudflare.created++
          return ok({ id: external, token: 'tunnel-secret' })
        }
        if (method === 'PUT') cloudflare.ingress = body.config.ingress
        if (method === 'DELETE') cloudflare.deleted++
        return ok({})
      }
      const id = pathname.split('/dns_records/')[1]
      if (method === 'POST') {
        const record = {
          ...JSON.parse(String(init!.body)),
          id: randomUUID().replaceAll('-', ''),
        }
        cloudflare.records.push(record)
        return ok(record)
      }
      const found = cloudflare.records.find((record) => record.id === id)
      if (id && !found)
        return Response.json({ success: false }, { status: 404 })
      if (method === 'DELETE')
        cloudflare.records = cloudflare.records.filter((r) => r !== found)
      return ok(id ? found : cloudflare.records)
    }
    const admin = randomUUID(),
      member = randomUUID(),
      host = randomUUID(),
      provider = randomUUID(),
      zone = randomUUID(),
      sessions = { admin: token(), member: token() },
      credential = token()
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
    const sync = async (report = {}) => {
      const response = await app.request('/connectors/cloudflare/sync', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${credential}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          applied: null,
          error: null,
          services: {},
          tunnels: {},
          ...report,
        }),
      })
      assert.equal(response.status, 200)
      return (await response.json()) as CloudflareState
    }
    try {
      await migrate()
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
        "INSERT INTO projects(slug,name) VALUES('demo','Demo'); INSERT INTO services(project_slug,slug,name,type) VALUES('demo','bot','Bot','application')",
      )
      await pool.query(
        "INSERT INTO memberships(user_id,project_slug,role) VALUES($1,'demo','member')",
        [member],
      )
      // This server is deliberately not in the private network.
      await pool.query(
        "INSERT INTO connectors(id,name,token,host,seen,capabilities) VALUES($1,'Bot host',$2,'h',now(),'{deploy}')",
        [host, digest(credential)],
      )
      await pool.query(
        'INSERT INTO inventory(connector_id,container_id,data) VALUES($1,$2,$3)',
        [
          host,
          'a'.repeat(64),
          {
            id: 'a'.repeat(64),
            name: 'bot-1',
            project: 'demo',
            application: 'bot',
            state: 'running',
          },
        ],
      )
      await pool.query(
        "INSERT INTO dns_providers(id,name,encrypted_token) VALUES($1,'Cloudflare',$2)",
        [provider, encryptDnsToken('provider-secret')],
      )
      await pool.query(
        "INSERT INTO dns_zones(id,provider_id,external_id,name,account_id) VALUES($1,$2,$3,'example.com','acct')",
        [zone, provider, zoneId],
      )
      const rule = {
        kind: 'zone',
        target: null,
        types: ['CNAME'],
        actions: ['read', 'create'],
      }
      await pool.query(
        "INSERT INTO dns_delegations(zone_id,project_slug,rules) VALUES($1,'demo',$2)",
        [zone, JSON.stringify([rule])],
      )
      const domains = '/projects/demo/services/bot/domains'
      const domain = (hostname: string) => ({
        connector_id: host,
        cloudflare: { zone },
        config: { hostname, port: 3000, container: 'bot-1' },
      })
      const status = async (...args: Parameters<typeof request>) => {
        const response = await request(...args)
        return [response.status, JSON.stringify(await response.json())] as const
      }
      // An old connector is refused before anything exists at Cloudflare.
      assert.equal(
        (await status(domains, 'POST', domain('bot.example.com')))[0],
        409,
      )
      await pool.query(
        "UPDATE connectors SET capabilities='{deploy,cloudflare-v1}'",
      )
      // Ordinary members need service and DNS permission for this.
      assert.notEqual(
        (await status(domains, 'POST', domain('bot.example.com'), 'member'))[0],
        201,
      )
      assert.equal(
        (await status(domains, 'POST', domain('bot.other.org')))[0],
        400,
      )
      assert.equal(cloudflare.created, 0)
      // A token without the tunnel permission gets a usable explanation.
      cloudflare.allowed = false
      const denied = await status(domains, 'POST', domain('bot.example.com'))
      assert.equal(denied[0], 409)
      assert.match(denied[1], /Cloudflare Tunnel \/ Edit/)
      cloudflare.allowed = true

      assert.equal(
        (await status(domains, 'POST', domain('bot.example.com')))[0],
        201,
      )
      const record = cloudflare.records.at(-1)
      assert.equal(record.content, `${external}.cfargotunnel.com`)
      assert.equal(record.proxied, true)
      assert.match(
        cloudflare.ingress[0]!.service,
        /^http:\/\/127\.0\.0\.1:3\d{4}$/,
      )
      assert.equal(cloudflare.ingress.at(-1)!.service, 'http_status:404')
      assert.equal(
        (await status(domains, 'POST', domain('bot.example.com')))[0],
        409,
      )

      // An existing record is kept, and the failed route is taken back.
      assert.equal(
        (await status(domains, 'POST', domain('taken.example.com')))[0],
        409,
      )
      await sweepCloudflare()
      assert.equal(cloudflare.records[0].content, '192.0.2.1')
      assert.equal(cloudflare.ingress.length, 2)

      // Something Kloud did not deploy uses the same tunnel.
      const external2 = {
        name: 'Webhook',
        connector_id: host,
        entry_connector: host,
        target: { kind: 'server', port: 8000 },
        entry: { kind: 'cloudflare', hostname: 'hook.example.com', zone },
      }
      assert.equal(
        (await status('/tunnels', 'POST', external2, 'member'))[0],
        403,
      )
      const hook = (await (await request('/tunnels', 'POST', external2)).json())
        .id
      assert.equal(cloudflare.created, 1)
      assert.equal(cloudflare.ingress.length, 3)

      // Only the server itself receives the tunnel credential.
      const state = await sync()
      assert.deepEqual(
        state.forwards.map(({ container, gateway, target_port }) => ({
          container,
          gateway,
          target_port,
        })),
        [
          { container: 'bot-1', gateway: undefined, target_port: 3000 },
          { container: undefined, gateway: true, target_port: 8000 },
        ],
      )
      assert.equal(state.tunnels[0]!.token, 'tunnel-secret')
      for (const path of [domains, '/mesh'])
        assert.doesNotMatch(
          await (await request(path)).text(),
          /tunnel-secret|provider-secret/,
        )
      assert.equal(
        (await app.request('/connectors/cloudflare/sync', { method: 'POST' }))
          .status,
        401,
      )

      // A release waits until the server forwards to its new container.
      assert.equal(await cloudflareApplied(pool as any, host), false)
      const live = {
        applied: state.desired,
        tunnels: { [state.tunnels[0]!.id]: 4 },
      }
      await sync(live)
      assert.equal(await cloudflareApplied(pool as any, host), true)
      const open = async () =>
        (await (await request(domains)).json()).map((d: any) => d.open)
      assert.deepEqual(await open(), [true])
      assert.equal(
        (await (await request('/mesh')).json()).tunnels.find(
          (t: any) => t.id === hook,
        ).open,
        true,
      )
      await sync({ ...live, tunnels: { [state.tunnels[0]!.id]: 0 } })
      assert.deepEqual(await open(), [false])
      await pool.query(
        `UPDATE service_domains SET config=jsonb_set(config,'{container}','"bot-2"')`,
      )
      assert.equal(await cloudflareApplied(pool as any, host), false)

      // The connection cannot be removed from under a public address.
      const connection = `/admin/dns/providers/${provider}`
      assert.equal((await status(connection, 'DELETE'))[0], 409)

      // Deleting a service while Cloudflare is down still cleans up later.
      cloudflare.down = true
      await pool.query("DELETE FROM services WHERE slug='bot'")
      assert.equal((await request(`/tunnels/${hook}`, 'DELETE')).status, 200)
      assert.equal((await sync()).tunnels.length, 0)
      assert.equal(cloudflare.records.length, 3)
      cloudflare.down = false
      await sweepCloudflare()
      assert.deepEqual(
        cloudflare.records.map((r) => r.name),
        ['taken.example.com'],
      )
      assert.equal(cloudflare.ingress.length, 1)

      assert.equal((await status(connection, 'DELETE'))[0], 200)
      assert.equal(cloudflare.deleted, 1)
    } finally {
      globalThis.fetch = originalFetch
      await pool.end()
      await db.query(`DROP SCHEMA ${schema} CASCADE`)
      await db.end()
    }
  },
)
