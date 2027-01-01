import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'

test(
  'somebody who manages one server sees and changes nothing of another one',
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL })
    const schema = `admins_${randomUUID().replaceAll('-', '')}`
    await db.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', `-c search_path=${schema}`)
    process.env.DATABASE_URL = url.href
    process.env.PLATFORM_ENCRYPTION_KEY = 'a'.repeat(64)
    const { pool } = await import('./db.js'),
      { migrate } = await import('./migrate.js'),
      { app } = await import('./app.js'),
      { token, digest, publicOrigin } = await import('./security.js')
    const ids = {
      owner: randomUUID(),
      friend: randomUUID(),
      // Manages projects and accounts, but is not an administrator.
      helper: randomUUID(),
    }
    type Who = keyof typeof ids
    const sessions: Record<Who, string> = {
      owner: token(),
      friend: token(),
      helper: token(),
    }
    const call = async (
      who: Who,
      path: string,
      method = 'GET',
      body?: unknown,
    ) => {
      const response = await app.request(path, {
        method,
        headers: {
          origin: publicOrigin,
          cookie: `session=${sessions[who]}`,
          'content-type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const text = await response.text()
      return { status: response.status, text }
    }
    try {
      await migrate()
      for (const who of Object.keys(ids) as Who[]) {
        await pool.query(
          'INSERT INTO users(id,username,admin,capabilities) VALUES($1,$2,$3,$4)',
          [
            ids[who],
            who,
            who === 'owner',
            who === 'helper' ? ['projects.manage', 'users.manage'] : [],
          ],
        )
        await pool.query(
          "INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,now()+interval '1 hour')",
          [digest(sessions[who]), ids[who]],
        )
      }
      const cloud = randomUUID(),
        home = randomUUID()
      for (const [id, name] of [
        [cloud, 'cloud'],
        [home, 'secret-home'],
      ])
        await pool.query(
          'INSERT INTO connectors(id,name,token,seen,docker_seen,discovery) VALUES($1,$2,$2,now(),now(),true)',
          [id, name],
        )
      const trusted = (limits: object) => ({
        name: 'Friend',
        limits: { trusted: true, ...limits },
      })
      const managed = trusted({ admin: true, servers: [cloud] })
      assert.equal(
        (await call('helper', '/spaces', 'POST', managed)).status,
        403,
      )
      assert.equal(
        (await call('owner', '/spaces', 'POST', trusted({ admin: true })))
          .status,
        400,
      )
      assert.equal(
        (
          await call(
            'owner',
            '/spaces',
            'POST',
            trusted({ admin: true, all_servers: true }),
          )
        ).status,
        400,
      )
      const made = await call('owner', '/spaces', 'POST', managed)
      assert.equal(made.status, 201)
      const space = JSON.parse(made.text).id as string
      // Nobody gets in, or changes the servers, through a lesser role.
      for (const [path, method, body] of [
        [`/spaces/${space}/members`, 'POST', { person: 'helper' }],
        [`/spaces/${space}`, 'PUT', trusted({ servers: [home] })],
      ] as const)
        assert.equal((await call('helper', path, method, body)).status, 403)
      assert.equal(
        (
          await call('owner', `/spaces/${space}/members`, 'POST', {
            person: 'friend',
          })
        ).status,
        201,
      )
      assert.equal(
        (
          await call('helper', `/admin/users/${ids.friend}`, 'PUT', {
            disabled: true,
          })
        ).status,
        403,
      )

      for (const path of [
        '/connectors',
        '/storage',
        `/metrics?space=${space}`,
      ]) {
        const { status, text } = await call('friend', path)
        assert.equal(status, 200)
        assert.match(text, /cloud/)
        assert.doesNotMatch(text, /secret-home/)
      }
      assert.equal((await call('friend', `/connectors/${cloud}`)).status, 200)
      assert.equal(
        (await call('friend', `/connectors/${cloud}/containers`)).status,
        200,
      )
      assert.equal(
        (
          await call('friend', `/admin/connectors/${cloud}`, 'PUT', {
            discovery: false,
            revoked: false,
          })
        ).status,
        200,
      )
      for (const [path, method, body] of [
        [`/connectors/${home}`],
        [`/connectors/${home}/containers`],
        [`/connectors/${home}/volumes`],
        [
          `/admin/connectors/${home}`,
          'PUT',
          { discovery: false, revoked: false },
        ],
        // Not even their own server may leave Kloud or get another token.
        [
          `/admin/connectors/${cloud}`,
          'PUT',
          { discovery: true, revoked: true },
        ],
        [`/admin/connectors/${cloud}/rotate`, 'POST'],
        ['/admin/connectors'],
        ['/admin/connectors', 'POST', { name: 'another' }],
        ['/admin/containers'],
        ['/admin/users'],
        ['/mesh'],
        ['/kloud-backup'],
        [`/spaces/${space}`, 'PUT', trusted({ all_servers: true })],
      ] as [string, string?, unknown?][])
        assert.equal(
          (await call('friend', path, method, body)).status,
          403,
          `${method ?? 'GET'} ${path}`,
        )

      // Taking it away works at once.
      await call(
        'owner',
        `/spaces/${space}`,
        'PUT',
        trusted({ servers: [cloud] }),
      )
      assert.equal((await call('friend', '/connectors')).status, 403)
    } finally {
      await pool.end()
      await db.query(`DROP SCHEMA ${schema} CASCADE`)
      await db.end()
    }
  },
)
