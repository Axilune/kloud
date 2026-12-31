import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'

test(
  'uploaded sites: permissions, releases, deployment, machine downloads and pruning',
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL })
    const schema = `sites_${randomUUID().replaceAll('-', '')}`
    await db.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', `-c search_path=${schema}`)
    process.env.DATABASE_URL = url.href
    process.env.PLATFORM_ENCRYPTION_KEY = 'ab'.repeat(32)
    const { pool } = await import('./db.js'),
      { migrate } = await import('./migrate.js'),
      { app } = await import('./app.js'),
      { digest, token, publicOrigin } = await import('./security.js')
    const admin = randomUUID(),
      reader = randomUUID(),
      host = randomUUID(),
      other = randomUUID(),
      credential = token(),
      otherCredential = token(),
      sessions = { admin: token(), reader: token() }
    const base = '/projects/demo/services/site'
    const request = (
      path: string,
      method = 'GET',
      body?: unknown,
      actor: keyof typeof sessions = 'admin',
    ) =>
      app.request(base + path, {
        method,
        headers: {
          origin: publicOrigin,
          cookie: `session=${sessions[actor]}`,
          'content-type':
            typeof body === 'string'
              ? 'application/octet-stream'
              : 'application/json',
        },
        body:
          body === undefined
            ? undefined
            : typeof body === 'string'
              ? body
              : JSON.stringify(body),
      })
    const upload = (path: string, body: string, actor?: 'reader') =>
      request(
        `/files/content?path=${encodeURIComponent(path)}`,
        'PUT',
        body,
        actor,
      )
    const machine = (path: string, body?: unknown, secret = credential) =>
      app.request(`/connectors/platform/${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          authorization: `Bearer ${secret}`,
          'content-type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    const ok = async (response: Response, status = 200) => {
      assert.equal(response.status, status, await response.clone().text())
      return (await response.json()) as any
    }
    try {
      await migrate()
      await pool.query(
        "INSERT INTO users(id,username,admin) VALUES($1,'admin',true),($2,'reader',false)",
        [admin, reader],
      )
      await pool.query(
        "INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,now()+interval '1 hour'),($3,$4,now()+interval '1 hour')",
        [digest(sessions.admin), admin, digest(sessions.reader), reader],
      )
      await pool.query(
        "INSERT INTO projects(slug,name) VALUES('demo','Demo'); INSERT INTO services(project_slug,slug,name,type) VALUES('demo','site','Site','application'),('demo','stack','Stack','compose')",
      )
      await pool.query(
        "INSERT INTO memberships(user_id,project_slug,role) VALUES($1,'demo','member')",
        [reader],
      )
      await pool.query(
        "INSERT INTO service_grants(user_id,project_slug,capability,service) VALUES($1,'demo','read','site')",
        [reader],
      )
      await pool.query(
        "INSERT INTO connectors(id,name,token,capabilities,seen,docker_seen) VALUES($1,'Host',$2,ARRAY['deploy','runtime','rollout-v1'],now(),now()),($3,'Other',$4,ARRAY['deploy'],now(),now())",
        [host, digest(credential), other, digest(otherCredential)],
      )
      assert.equal((await upload('index.html', 'x', 'reader')).status, 403)
      assert.equal((await upload('../index.html', 'x')).status, 400)
      assert.equal(
        (
          await app.request(
            '/projects/demo/services/stack/files/content?path=index.html',
            {
              method: 'PUT',
              headers: {
                origin: publicOrigin,
                cookie: `session=${sessions.admin}`,
              },
              body: 'x',
            },
          )
        ).status,
        400,
      )
      await ok(await upload('docs/a.txt', 'a'))
      assert.equal((await request('/files/release', 'POST', {})).status, 400)
      const index = await ok(await upload('index.html', '<h1>one</h1>'))
      assert.equal(
        (await ok(await request('/files', 'GET', undefined, 'reader'))).files
          .length,
        2,
      )
      const release = await ok(await request('/files/release', 'POST', {}), 201)
      assert.equal(
        (await ok(await request('/files/release', 'POST', {}), 201)).id,
        release.id,
        'publishing unchanged files reuses the release',
      )
      const config = {
        connector_id: host,
        source: { type: 'static', release: release.id, spa: false },
        runtime: { ports: [{ host: 8080, container: 80 }] },
      }
      assert.equal(
        (await request('/configuration', 'PUT', { config })).status,
        409,
        'an older connector cannot take a static site',
      )
      await pool.query(
        "UPDATE connectors SET capabilities=capabilities || ARRAY['static-v1'] WHERE id=$1",
        [host],
      )
      const saved = await ok(
        await request('/configuration', 'PUT', { config }),
        201,
      )
      await ok(
        await request('/deploy', 'POST', {
          revision: saved.id,
          request_key: randomUUID(),
        }),
        202,
      )
      const download = (id: string, secret?: string) =>
        machine(`${id}/site/${index.sha256}`, undefined, secret)
      const { job } = await ok(await machine('claim', {}))
      assert.deepEqual(
        job.site.manifest.map((file: any) => file.path),
        ['docs/a.txt', 'index.html'],
      )
      const content = await download(job.id)
      assert.equal(await content.text(), '<h1>one</h1>')
      assert.equal((await download(job.id, otherCredential)).status, 404)
      // Replacing the working file keeps what the release refers to.
      await ok(await upload('index.html', '<h1>two</h1>'))
      await ok(
        await request('/files/delete', 'POST', { paths: ['docs/a.txt'] }),
      )
      assert.equal((await download(job.id)).status, 200)
      await ok(
        await machine(`${job.id}/result`, {
          status: 'succeeded',
          log: 'done',
          artifacts: { image: 'sha256:abc' },
        }),
      )
      assert.equal(
        (await download(job.id)).status,
        404,
        'files are only readable while the run is active',
      )
      await ok(await request('/files/delete', 'POST', { all: true }))
      const count = async () =>
        (await pool.query('SELECT count(*)::int AS n FROM site_blobs')).rows[0]
          .n
      assert.equal(await count(), 2, 'the kept release still owns its contents')
      await pool.query('DELETE FROM site_releases')
      await ok(await upload('a.txt', 'z'))
      await ok(await request('/files/delete', 'POST', { all: true }))
      assert.equal(await count(), 0)
      assert.equal(
        (await request('/configuration', 'PUT', { config, previous: saved.id }))
          .status,
        400,
        'a removed release cannot be saved again',
      )
    } finally {
      await pool.end()
      await db.query(`DROP SCHEMA ${schema} CASCADE`)
      await db.end()
    }
  },
)
