import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'

function selfSigned(hostname: string) {
  const folder = mkdtempSync(join(tmpdir(), 'kloud-certificate-'))
  try {
    execFileSync(
      'openssl',
      [
        ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '90'],
        ...['-keyout', 'key.pem', '-out', 'certificate.pem'],
        ...['-subj', '/O=Test CA', '-addext', `subjectAltName=DNS:${hostname}`],
      ],
      { cwd: folder, stdio: 'ignore' },
    )
    return {
      certificate: readFileSync(join(folder, 'certificate.pem'), 'utf8'),
      private_key: readFileSync(join(folder, 'key.pem'), 'utf8'),
    }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

test(
  'own certificates, page width, tags and trusted spaces',
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL })
    const schema = `preferences_${randomUUID().replaceAll('-', '')}`
    await db.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', `-c search_path=${schema}`)
    process.env.DATABASE_URL = url.href
    process.env.PLATFORM_ENCRYPTION_KEY = 'a'.repeat(64)
    const { pool } = await import('./db.js'),
      { migrate } = await import('./migrate.js'),
      { app } = await import('./app.js'),
      { token, digest, publicOrigin } = await import('./security.js')
    const people = ['owner', 'friend'] as const
    type Person = (typeof people)[number]
    const sessions = { owner: token(), friend: token() }
    const ids = { owner: randomUUID(), friend: randomUUID() }
    const send = async (
      headers: Record<string, string>,
      path: string,
      method: string,
      body?: unknown,
    ) => {
      const response = await app.request(path, {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const text = await response.text()
      let parsed: any = text
      try {
        parsed = JSON.parse(text)
      } catch {}
      return { status: response.status, body: parsed, text }
    }
    const request = (
      who: Person,
      path: string,
      method = 'GET',
      body?: unknown,
    ) =>
      send(
        { origin: publicOrigin, cookie: `session=${sessions[who]}` },
        path,
        method,
        body,
      )
    const ok = async (...args: Parameters<typeof request>) => {
      const result = await request(...args)
      assert.ok(
        result.status < 300,
        `${args[1]}: ${result.status} ${result.text}`,
      )
      return result.body
    }
    try {
      await migrate()
      await migrate()
      for (const who of people) {
        await pool.query(
          'INSERT INTO users(id,username,admin) VALUES($1,$2,$3)',
          [ids[who], who, who === 'owner'],
        )
        await pool.query(
          "INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,now()+interval '1 hour')",
          [digest(sessions[who]), ids[who]],
        )
      }
      const servers = [
        { id: randomUUID(), secret: token() },
        { id: randomUUID(), secret: token() },
      ] as const
      for (const [index, server] of servers.entries())
        await pool.query(
          'INSERT INTO connectors(id,name,host,token,docker_seen,seen,discovery,private_addresses,capabilities) VALUES($1,$2,$2,$3,now(),now(),true,$4,$5)',
          [
            server.id,
            `server-${index}`,
            digest(server.secret),
            '[]',
            [
              'deploy',
              'rollout-v1',
              'proxy',
              'certificates-v1',
              'restricted-v1',
            ],
          ],
        )
      // A server sends no browser origin.
      const machine = (secret: string, path: string, body: unknown) =>
        send(
          { authorization: `Bearer ${secret}` },
          `/connectors/platform/${path}`,
          'POST',
          body,
        )

      // Page width: everyone follows the default until they choose their own.
      assert.deepEqual(await ok('friend', '/appearance'), {
        default_width: 'comfortable',
        own_width: null,
      })
      await ok('owner', '/appearance/default', 'PUT', { width: 'wide' })
      await ok('friend', '/appearance', 'PUT', { width: 'full' })
      assert.deepEqual(await ok('friend', '/appearance'), {
        default_width: 'wide',
        own_width: 'full',
      })
      assert.equal((await ok('owner', '/appearance')).own_width, null)
      assert.equal(
        (
          await request('friend', '/appearance/default', 'PUT', {
            width: 'full',
          })
        ).status,
        403,
      )

      // Tags
      await pool.query("INSERT INTO projects(slug,name) VALUES('shop','Shop')")
      await pool.query(
        "INSERT INTO services(project_slug,slug,name,type) VALUES('shop','web','Web','application')",
      )
      await ok('owner', '/projects/shop/services/web/tag', 'PUT', {
        tag: '  Websites ',
      })
      const row = async () =>
        (await ok('owner', '/apps')).apps.find(
          (item: any) => item.slug === 'web',
        )
      assert.equal((await row()).tag, 'Websites')
      assert.ok(
        (
          await request('friend', '/projects/shop/services/web/tag', 'PUT', {
            tag: 'Mine',
          })
        ).status >= 403,
      )
      await ok('owner', '/projects/shop/services/web/tag', 'PUT', { tag: null })
      assert.equal((await row()).tag, null)

      // Own certificates
      const domain = randomUUID(),
        hostname = 'bank.example.com'
      await pool.query(
        'INSERT INTO service_domains(id,project,service,connector_id,config) VALUES($1,$2,$3,$4,$5)',
        [
          domain,
          'shop',
          'web',
          servers[0].id,
          {
            hostname,
            path: '/',
            port: 80,
            https: true,
            redirect: true,
            container: 'kloud-shop-web',
          },
        ],
      )
      const path = `/projects/shop/services/web/domains/${domain}/certificate`
      const own = selfSigned(hostname),
        other = selfSigned('other.example.com')
      const mixed = await request('owner', path, 'PUT', {
        certificate: own.certificate,
        private_key: other.private_key,
      })
      assert.equal(mixed.status, 400)
      assert.match(mixed.text, /another certificate/)
      assert.equal((await request('owner', path, 'PUT', other)).status, 400)
      assert.ok((await request('friend', path, 'PUT', own)).status >= 403)
      await ok('owner', path, 'PUT', own)
      const listed = await ok('owner', '/projects/shop/services/web/domains')
      assert.ok(listed[0].uploaded.expires)
      assert.doesNotMatch(JSON.stringify(listed), /PRIVATE KEY/)
      const stored = await pool.query('SELECT * FROM domain_certificates')
      assert.doesNotMatch(JSON.stringify(stored.rows), /PRIVATE KEY/)
      // Only the server that receives the visitors of the domain gets the key.
      const given = await machine(servers[0].secret, 'certificate', {
        hostname,
      })
      assert.equal(given.status, 200)
      assert.match(given.text, /PRIVATE KEY/)
      assert.equal(
        (await machine(servers[1].secret, 'certificate', { hostname })).status,
        404,
      )
      assert.equal(
        (await machine('wrong', 'certificate', { hostname })).status,
        401,
      )
      await ok('owner', path, 'DELETE')
      assert.equal(
        (await machine(servers[0].secret, 'certificate', { hostname })).status,
        404,
      )

      // A trusted friend has no limits, and still only their own space.
      const limits = {
        servers: [],
        memory_mb: 512,
        cpus: 1,
        domains: [],
        own_domains: false,
        ports: null,
        trusted: true,
        all_servers: true,
      }
      const space = await ok('owner', '/spaces', 'POST', {
        name: 'Friend',
        limits,
      })
      await ok('owner', `/spaces/${space.id}/members`, 'POST', {
        person: 'friend',
      })
      const mine = (await ok('friend', '/spaces')) as any
      const seen = (mine.spaces ?? mine)[0]
      assert.equal(seen.limits.trusted, true)
      assert.equal(seen.servers.length, 2)
      assert.equal((await request('friend', '/projects/shop')).status, 404)
      assert.equal(
        (await request('friend', '/spaces', 'POST', { name: 'x', limits }))
          .status,
        403,
      )
      assert.equal(
        (
          await request('friend', `/spaces/${space.id}`, 'PUT', {
            name: 'x',
            limits,
          })
        ).status,
        403,
      )
    } finally {
      await pool.end()
      await db.query(`DROP SCHEMA ${schema} CASCADE`)
      await db.end()
    }
  },
)
