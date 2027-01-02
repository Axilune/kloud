import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'

test(
  'the Integrations page shows people their own connections, and keeps secrets and other people out',
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const root = new pg.Pool({
      connectionString: process.env.TEST_DATABASE_URL,
    })
    const schema = `integrations_${randomUUID().replaceAll('-', '')}`
    await root.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', `-c search_path=${schema}`)
    process.env.DATABASE_URL = url.href
    process.env.PLATFORM_ENCRYPTION_KEY = 'ac'.repeat(32)
    const { pool } = await import('./db.js'),
      { migrate } = await import('./migrate.js'),
      { app } = await import('./app.js'),
      { digest, token, publicOrigin } = await import('./security.js')
    const people = [randomUUID(), randomUUID(), randomUUID()]
    const sessions = people.map(() => token())
    let status = 200
    const originalFetch = globalThis.fetch
    globalThis.fetch = async () =>
      status === 200
        ? Response.json({ id: 1, login: 'me', full_name: 'me/site' })
        : Response.json({ message: 'no' }, { status })
    const request = async (
      actor: number,
      path: string,
      method = 'GET',
      body?: unknown,
    ) => {
      const response = await app.request(`/integrations${path}`, {
        method,
        headers: {
          origin: publicOrigin,
          cookie: `session=${sessions[actor]}`,
          'content-type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const text = await response.text()
      const shown = method === 'GET' && path.endsWith('/secret') && response.ok
      assert.ok(
        shown || !text.includes('top-secret'),
        `${method} ${path} shows a secret`,
      )
      return { status: response.status, body: text ? JSON.parse(text) : null }
    }
    try {
      await migrate()
      await pool.query(
        "INSERT INTO users(id,username,admin,capabilities) VALUES($1,'admin',true,'{}'),($2,'owner',false,ARRAY['git.create']),($3,'other',false,'{}')",
        people,
      )
      for (const [index, id] of people.entries())
        await pool.query(
          "INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,now()+interval '1 hour')",
          [digest(sessions[index]!), id],
        )
      await pool.query(
        "INSERT INTO projects(slug,name) VALUES('alpha','Alpha'),('beta','Beta')",
      )
      await pool.query(
        "INSERT INTO memberships(user_id,project_slug,role) VALUES($1,'alpha','member'),($2,'alpha','member')",
        [people[1], people[2]],
      )
      const github = (name: string, who: unknown) => ({
        kind: 'github',
        token: 'top-secret',
        name,
        who,
      })

      // A token that GitHub refuses is not a signed-out person, and not saved.
      status = 401
      const refused = await request(
        1,
        '/git',
        'POST',
        github('A', { type: 'me' }),
      )
      assert.equal(refused.status, 422)
      status = 200
      assert.equal((await request(1, '')).body.git.length, 0)

      const made = await request(1, '/git', 'POST', github('A', { type: 'me' }))
      assert.equal(made.status, 201, JSON.stringify(made.body))
      const { id } = made.body
      assert.equal((await request(1, '')).body.git[0].mine, true)
      assert.equal((await request(2, '')).body.git.length, 0)
      const other = await request(2, `/git/${id}`, 'PUT', { name: 'Mine now' })
      assert.ok([403, 404].includes(other.status))

      // Only projects that the person is in, and only admins share with all.
      for (const who of [
        { type: 'projects', projects: ['beta'] },
        { type: 'all' },
      ])
        assert.ok(
          [403, 404].includes(
            (await request(1, `/git/${id}`, 'PUT', { who })).status,
          ),
          JSON.stringify(who),
        )
      assert.ok(
        [403, 404].includes(
          (await request(2, '/git', 'POST', github('B', { type: 'me' })))
            .status,
        ),
      )

      // The result of a test stays with the connection.
      status = 401
      const tested = await request(1, `/git/${id}/test`, 'POST', {})
      assert.equal(tested.body.works, false)
      assert.equal(tested.body.problem, 'refused')
      assert.equal((await request(1, '')).body.git[0].problem, 'refused')
      status = 200
      const fixed = await request(1, `/git/${id}/secret`, 'PUT', {
        token: 'top-secret',
      })
      assert.equal(fixed.body.tested, true)
      assert.equal((await request(1, '')).body.git[0].problem, null)

      // Only the person who added it sees it again.
      const seen = await request(1, `/git/${id}/secret`)
      assert.deepEqual(seen.body, { token: 'top-secret' })
      for (const actor of [0, 2])
        assert.ok(
          [403, 404].includes(
            (await request(actor, `/git/${id}/secret`)).status,
          ),
        )

      // Admins can rename and remove what others made, not take it over.
      const taken = await request(0, `/git/${id}/secret`, 'PUT', { token: 'x' })
      assert.ok([403, 404].includes(taken.status))
      assert.ok((await request(0, `/git/${id}`, 'DELETE')).status < 300)
      assert.equal((await request(1, '')).body.git.length, 0)
    } finally {
      globalThis.fetch = originalFetch
      await pool.end()
      await root.query(`DROP SCHEMA ${schema} CASCADE`)
      await root.end()
    }
  },
)
