import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'

// Asks github.com about public repositories, so it needs a network.
test(
  'a pasted link deploys as public, through an own connection, or explains how to connect',
  { skip: !process.env.TEST_DATABASE_URL || !process.env.RUN_GIT_LIVE },
  async () => {
    const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL })
    const schema = `link_${randomUUID().replaceAll('-', '')}`
    await db.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', `-c search_path=${schema}`)
    process.env.DATABASE_URL = url.href
    process.env.PLATFORM_ENCRYPTION_KEY = 'ac'.repeat(32)
    const { pool } = await import('./db.js')
    const { migrate } = await import('./migrate.js')
    const { app } = await import('./app.js')
    const { digest, token, publicOrigin } = await import('./security.js')
    const { validateGitSource, resolveGitSource, latestCommit } =
      await import('./git-connections.js')
    const { seal } = await import('./platform-secrets.js')
    const [owner, friend] = [randomUUID(), randomUUID()]
    const sessions: Record<string, string> = {
      [owner]: token(),
      [friend]: token(),
    }
    const secret = 'kloud-test-private/kloud-test-secret'
    const originalFetch = globalThis.fetch
    const commit = 'a'.repeat(40)
    globalThis.fetch = async (input, options) => {
      const path = String(input).replace('https://api.github.com/repos/', '')
      const json = (body: unknown) => new Response(JSON.stringify(body))
      assert.equal(
        (options?.headers as Record<string, string>).authorization,
        'Bearer owner-pat',
      )
      if (path === secret)
        return json({
          id: 99,
          full_name: secret,
          default_branch: 'main',
          private: true,
          permissions: { admin: true },
        })
      if (path.startsWith(`${secret}/branches?`))
        return json([{ name: 'main', commit: { sha: commit } }])
      if (path === `${secret}/branches/main`)
        return json({ commit: { sha: commit } })
      if (path.startsWith(`${secret}/git/trees/`))
        return json({
          tree: [
            { path: 'compose.yaml', type: 'blob' },
            { path: 'web/Dockerfile', type: 'blob' },
          ],
        })
      return new Response('{}', { status: 404 })
    }
    const paste = (user: string, link: string, project = 'demo') =>
      app.request(`/projects/${project}/git-link`, {
        method: 'POST',
        headers: {
          origin: publicOrigin,
          cookie: `session=${sessions[user]}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ service: 'web', url: link }),
      })
    const pasted = async (user: string, link: string, project?: string) => {
      const response = await paste(user, link, project)
      assert.equal(response.status, 200, await response.clone().text())
      return (await response.json()) as any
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
        "INSERT INTO projects(slug,name) VALUES('demo','Demo'),('other','Other'); INSERT INTO services(project_slug,slug,name,type) VALUES('demo','web','Web','application'),('other','web','Web','application')",
      )
      await pool.query(
        "INSERT INTO memberships(user_id,project_slug,role) VALUES($1,'demo','admin')",
        [friend],
      )
      await pool.query(
        "INSERT INTO git_connections(id,project,name,provider,origin,owner,encrypted_credentials) VALUES($1,'demo','Owner token','github','https://github.com',$2,$3)",
        [randomUUID(), owner, seal({ token: 'owner-pat' })],
      )

      const open = await pasted(friend, 'github.com/octocat/Hello-World')
      assert.equal(open.access, 'public')
      assert.equal(open.auto_deploy, false)
      assert.equal(open.branch, 'master')
      assert.match(open.inspection.commit, /^[a-f0-9]{40}$/)

      const own = await pasted(
        owner,
        `https://github.com/${secret}/tree/main/web`,
      )
      assert.equal(own.access, 'connection')
      assert.equal(own.auto_deploy, true)
      assert.equal(own.inspection.build_file, 'web/Dockerfile')
      assert.equal(own.inspection.options[0].kind, 'dockerfile')

      // The same answers before the app exists, and nothing is created for it.
      const early = async (user: string, body: object) => {
        const response = await app.request('/git-link', {
          method: 'POST',
          headers: {
            origin: publicOrigin,
            cookie: `session=${sessions[user]}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(body),
        })
        return { status: response.status, body: (await response.json()) as any }
      }
      const link = `https://github.com/${secret}`
      assert.equal(
        (await early(owner, { url: link })).body.access,
        'connection',
      )
      assert.equal((await early(friend, { url: link })).status, 403)
      const space = randomUUID()
      assert.equal((await early(friend, { url: link, space })).status, 404)
      await pool.query(
        "INSERT INTO spaces(id,name,limits) VALUES($1,'Friend','{}')",
        [space],
      )
      await pool.query(
        'INSERT INTO space_members(space,user_id) VALUES($1,$2)',
        [space, friend],
      )
      for (const place of [{ space }, { project: 'demo' }]) {
        const answer = (await early(friend, { url: link, ...place })).body
        assert.equal(answer.access, 'none')
        assert.ok(!JSON.stringify(answer).includes('Owner token'))
      }
      assert.equal(
        (await early(friend, { url: link, project: 'other' })).status >= 400,
        true,
      )
      assert.equal(
        (await pool.query('SELECT count(*)::int AS n FROM projects')).rows[0].n,
        2,
      )

      // Someone else's connection is neither used nor mentioned.
      const hidden = await pasted(friend, `https://github.com/${secret}`)
      assert.equal(hidden.access, 'none')
      assert.equal(hidden.help.can_connect, false)
      assert.match(hidden.help.token.url, /contents=read/)
      const missing = await pasted(
        friend,
        `https://github.com/${secret}-missing`,
      )
      assert.equal(
        JSON.stringify(hidden).replaceAll(secret, 'x'),
        JSON.stringify(missing).replaceAll(`${secret}-missing`, 'x'),
      )
      assert.ok(!JSON.stringify(hidden).includes('Owner token'))
      assert.equal(
        (await paste(friend, 'https://github.com/octocat/Hello-World', 'other'))
          .status >= 400,
        true,
      )

      // Neither the server's network nor, for a friend, unknown hosts.
      assert.equal((await paste(owner, 'https://127.0.0.1/a/b')).status, 400)
      assert.equal((await paste(friend, 'https://example.com/a/b')).status, 403)

      // The saved source keeps its own limits, whatever the browser sends.
      const user = (
        await pool.query('SELECT * FROM users WHERE id=$1', [friend])
      ).rows[0]
      user.capabilities ??= []
      const config: any = {
        connector_id: randomUUID(),
        container_name: 'kloud-demo-web',
        repository: open.repository,
        provider_url: open.provider_url,
        repository_id: 'made-up',
        branch: open.branch,
        kind: 'dockerfile',
        build_file: 'Dockerfile',
        context: '.',
        service: 'app',
        enabled: true,
      }
      await validateGitSource(pool as any, user, 'demo', 'web', config)
      assert.equal(config.enabled, false)
      assert.equal(config.repository_id, open.repository_id)
      assert.deepEqual(
        await resolveGitSource(pool as any, 'demo', 'web', config),
        { url: 'https://github.com/octocat/Hello-World.git' },
      )
      assert.equal(
        await latestCommit(pool as any, 'demo', config),
        open.inspection.commit,
      )
      await assert.rejects(
        validateGitSource(pool as any, user, 'demo', 'web', {
          ...config,
          repository: secret,
        }),
      )
    } finally {
      globalThis.fetch = originalFetch
      await pool.end()
      await db.query(`DROP SCHEMA ${schema} CASCADE`)
      await db.end()
    }
  },
)
