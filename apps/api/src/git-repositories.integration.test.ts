import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import pg from 'pg'

test(
  'the repositories of connected GitHub Apps are listed before an app exists',
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL })
    const schema = `repositories_${randomUUID().replaceAll('-', '')}`
    await db.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', `-c search_path=${schema}`)
    process.env.DATABASE_URL = url.href
    process.env.PLATFORM_ENCRYPTION_KEY = 'ac'.repeat(32)
    const { pool } = await import('./db.js')
    const { migrate } = await import('./migrate.js')
    const { app } = await import('./app.js')
    const { digest, token, publicOrigin } = await import('./security.js')
    const { seal } = await import('./platform-secrets.js')
    const [owner, friend] = [randomUUID(), randomUUID()]
    const sessions: Record<string, string> = {
      [owner]: token(),
      [friend]: token(),
    }
    const private_key = generateKeyPairSync('rsa', { modulusLength: 2048 })
      .privateKey.export({ type: 'pkcs8', format: 'pem' })
      .toString()
    const repository = (id: number, name: string) => ({
      id,
      full_name: name,
      default_branch: 'main',
      private: true,
    })
    const many = Array.from({ length: 101 }, (_, i) =>
      repository(i + 1, `team/app-${String(i).padStart(3, '0')}`),
    )
    const originalFetch = globalThis.fetch
    globalThis.fetch = async (input, options) => {
      const url = new URL(String(input))
      const json = (body: unknown) => new Response(JSON.stringify(body))
      const minted = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(
        url.pathname,
      )
      // The third installation was removed on GitHub.
      if (minted?.[1] === '3') return new Response('{}', { status: 404 })
      if (minted) return json({ token: `installation-${minted[1]}` })
      assert.equal(url.pathname, '/installation/repositories')
      const all =
        (options?.headers as Record<string, string>).authorization ===
        'Bearer installation-1'
          ? many
          : // Also in the first installation, so it is listed once.
            [repository(500, 'me/blog'), many[0]]
      const page = Number(url.searchParams.get('page'))
      return json({
        total_count: all.length,
        repositories: all.slice((page - 1) * 100, page * 100),
      })
    }
    const list = async (user: string, path = '/git-repositories') => {
      const response = await app.request(path, {
        headers: {
          origin: publicOrigin,
          cookie: `session=${sessions[user]}`,
        },
      })
      return { status: response.status, body: (await response.json()) as any }
    }
    try {
      await migrate()
      await pool.query(
        "INSERT INTO users(id,username,admin) VALUES($1,'owner',true),($2,'friend',false)",
        [owner, friend],
      )
      for (const [id, value] of Object.entries(sessions))
        await pool.query(
          "INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,now()+interval '1 hour')",
          [digest(value), id],
        )
      await pool.query(
        "INSERT INTO projects(slug,name) VALUES('demo','Demo'); INSERT INTO services(project_slug,slug,name,type) VALUES('demo','web','Web','application')",
      )
      const none = (await list(owner)).body
      assert.deepEqual(none, {
        can_connect: true,
        apps: [],
        repositories: [],
        failed: [],
        more: false,
      })
      for (const installation_id of [1, 2, 3])
        await pool.query(
          "INSERT INTO git_connections(id,project,name,provider,origin,owner,encrypted_credentials,identity) VALUES($1,NULL,$2,'github_app','https://github.com',$3,$4,$5)",
          [
            randomUUID(),
            `App ${installation_id}`,
            owner,
            seal({ app_id: '7', private_key, installation_id }),
            { installation_id, slug: `app-${installation_id}` },
          ],
        )
      const own = await list(owner)
      assert.equal(own.status, 200, JSON.stringify(own.body))
      assert.equal(own.body.repositories.length, 102)
      assert.deepEqual(own.body.repositories[0], {
        name: 'me/blog',
        url: 'https://github.com/me/blog',
      })
      assert.deepEqual(own.body.failed, ['App 3'])
      assert.equal(own.body.more, false)
      assert.equal(
        own.body.apps[0].manage_url,
        'https://github.com/apps/app-1/installations/new',
      )
      assert.ok(!JSON.stringify(own.body).includes('installation-1'))
      const made = await list(
        owner,
        '/projects/demo/git-repositories?service=web',
      )
      assert.equal(made.body.repositories.length, 102)

      // Someone else's apps are neither listed nor mentioned.
      assert.equal((await list(friend)).status, 403)
      assert.ok(
        (await list(friend, '/projects/demo/git-repositories?service=web'))
          .status >= 400,
      )
      const space = randomUUID()
      await pool.query(
        "INSERT INTO spaces(id,name,limits) VALUES($1,'Friend','{}')",
        [space],
      )
      assert.equal(
        (await list(friend, `/git-repositories?space=${space}`)).status,
        404,
      )
      await pool.query(
        'INSERT INTO space_members(space,user_id) VALUES($1,$2)',
        [space, friend],
      )
      assert.deepEqual(
        (await list(friend, `/git-repositories?space=${space}`)).body,
        none,
      )
    } finally {
      globalThis.fetch = originalFetch
      await pool.end()
      await db.query(`DROP SCHEMA ${schema} CASCADE`)
      await db.end()
    }
  },
)
