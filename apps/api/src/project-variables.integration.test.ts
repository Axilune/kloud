import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'

test(
  'variables of a project reach the chosen apps with their next deployment or restart',
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL })
    const schema = `shared_${randomUUID().replaceAll('-', '')}`
    await db.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', `-c search_path=${schema}`)
    process.env.DATABASE_URL = url.href
    process.env.PLATFORM_ENCRYPTION_KEY = 'ab'.repeat(32)
    const { pool, transaction } = await import('./db.js')
    const { migrate } = await import('./migrate.js')
    const { app } = await import('./app.js')
    const { unseal } = await import('./platform-secrets.js')
    const { safeRunLog } = await import('./run-log.js')
    const { leaveShared, sharedNow } = await import('./shared-variables.js')
    const { digest, token, publicOrigin } = await import('./security.js')
    const admin = randomUUID(),
      member = randomUUID(),
      host = randomUUID(),
      worker = token()
    const sessions = [token(), token()]
    const call = async (
      path: string,
      method = 'GET',
      body?: unknown,
      as = 0,
    ) => {
      const response = await app.request(`/projects/demo${path}`, {
        method,
        headers: {
          origin: publicOrigin,
          cookie: `session=${sessions[as]}`,
          'content-type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      return { status: response.status, body: (await response.json()) as any }
    }
    const claim = async () => {
      const response = await app.request('/connectors/platform/claim', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${worker}`,
          'content-type': 'application/json',
        },
        body: '{}',
      })
      return ((await response.json()) as any).job
    }
    const finish = (id: string) =>
      pool.query(
        `UPDATE service_runs SET status='succeeded',finished=now(),artifacts='{"image":"sha256:abc"}' WHERE id=$1`,
        [id],
      )
    const history = async () => (await call('/services/web/configuration')).body
    let revision = ''
    const deploy = async (more: object = {}) => {
      const result = await call('/services/web/deploy', 'POST', {
        revision,
        request_key: randomUUID(),
        ...more,
      })
      assert.equal(result.status, 202, JSON.stringify(result.body))
      const job = await claim()
      assert.equal(job.id, result.body.id)
      assert.equal('encrypted_shared' in job, false)
      return job
    }
    const change = (name: string, more: object) =>
      call(`/variables/${name}`, 'PUT', {
        secret: true,
        type: null,
        apps: ['web'],
        ...more,
      })
    try {
      await migrate()
      await migrate()
      await pool.query(
        "INSERT INTO users(id,username,admin) VALUES($1,'admin',true),($2,'member',false)",
        [admin, member],
      )
      await pool.query(
        "INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,now()+interval '1 hour'),($3,$4,now()+interval '1 hour')",
        [digest(sessions[0]!), admin, digest(sessions[1]!), member],
      )
      await pool.query(
        "INSERT INTO projects(slug,name) VALUES('demo','Demo'),('other','Other'); INSERT INTO services(project_slug,slug,name,type) VALUES('demo','web','Web','application'),('demo','worker','Worker','application')",
      )
      await pool.query(
        "INSERT INTO memberships(user_id,project_slug,role) VALUES($1,'demo','member')",
        [member],
      )
      await pool.query(
        "INSERT INTO service_grants(user_id,project_slug,capability,service) VALUES($1,'demo','deploy',NULL),($1,'demo','reveal',NULL)",
        [member],
      )
      await pool.query(
        "INSERT INTO connectors(id,name,token,capabilities) VALUES($1,'Host',$2,ARRAY['deploy','rollout-v1'])",
        [host, digest(worker)],
      )
      const saved = await call('/services/web/configuration', 'PUT', {
        config: {
          connector_id: host,
          source: { type: 'image', image: 'nginx:alpine' },
          runtime: { environment: { LEVEL: 'debug' } },
        },
      })
      assert.equal(saved.status, 201, JSON.stringify(saved.body))
      revision = saved.body.id
      const first = await deploy()
      assert.deepEqual(first.config.runtime.environment, { LEVEL: 'debug' })
      await finish(first.id)
      assert.equal((await history()).needs_deployment, false)

      const add = {
        variables: [
          { name: 'LEVEL', value: 'info' },
          { name: 'API_KEY', value: 'very-private' },
        ],
        secret: true,
        type: null,
        apps: ['web', 'worker'],
      }
      // Rights on every app are not rights on the project.
      assert.equal((await call('/variables', 'POST', add, 1)).status, 403)
      assert.equal((await call('/variables', 'GET', undefined, 1)).status, 403)
      assert.equal(
        (await call('/variables', 'POST', { ...add, apps: ['gone'] })).status,
        400,
      )
      assert.deepEqual((await call('/variables')).body.variables, [])
      assert.equal((await call('/variables', 'POST', add)).status, 201)
      assert.equal((await call('/variables', 'POST', add)).status, 409)
      const list = (await call('/variables')).body
      assert.equal(JSON.stringify(list).includes('very-private'), false)
      assert.deepEqual(
        list.variables.map((item: any) => [
          item.name,
          item.value,
          item.apps.map((row: any) => [row.slug, row.own]),
        ]),
        [
          [
            'API_KEY',
            null,
            [
              ['web', false],
              ['worker', false],
            ],
          ],
          [
            'LEVEL',
            null,
            [
              ['web', true],
              ['worker', false],
            ],
          ],
        ],
      )
      assert.equal(
        (await call('/variables/API_KEY/value')).body.value,
        'very-private',
      )
      assert.equal(
        (await call('/variables/API_KEY/value', 'GET', undefined, 1)).status,
        403,
      )
      const stored = await pool.query(
        'SELECT encrypted_value FROM project_variables',
      )
      assert.equal(JSON.stringify(stored.rows).includes('very-private'), false)

      // Nothing is deployed, and the app says that something waits.
      assert.equal(await claim(), null)
      let now = await history()
      assert.equal(now.needs_deployment, true)
      assert.equal(now.restart.possible, true)
      assert.deepEqual(
        now.shared.map((item: any) => item.name),
        ['API_KEY', 'LEVEL'],
      )
      assert.equal(JSON.stringify(now).includes('very-private'), false)

      const second = await deploy({ restart: true })
      assert.deepEqual(second.config.runtime.environment, {
        API_KEY: 'very-private',
        LEVEL: 'debug',
      })
      assert.deepEqual(second.artifacts, { image: 'sha256:abc' })
      assert.equal(
        await safeRunLog(second.id, 'key very-private'),
        'key [redacted]',
      )
      // It waits with the value of then, and a later one is for the next time.
      assert.equal(
        (await change('API_KEY', { value: 'newer-value' })).status,
        200,
      )
      await finish(second.id)
      assert.equal((await history()).needs_deployment, true)
      // What the app overrides does not matter to it.
      const third = await deploy()
      assert.equal(third.config.runtime.environment.API_KEY, 'newer-value')
      await finish(third.id)
      await change('LEVEL', { value: 'warn', secret: false })
      assert.equal((await history()).needs_deployment, false)
      assert.equal(
        (await call('/variables')).body.variables.find(
          (item: any) => item.name === 'LEVEL',
        ).value,
        'warn',
      )

      // The value stays when only the apps change.
      await change('API_KEY', { apps: ['web'] })
      assert.equal(
        (await call('/variables/API_KEY/value')).body.value,
        'newer-value',
      )
      // An older version comes back with what it got then.
      const back = await deploy({ rollback: second.id })
      assert.equal(back.config.runtime.environment.API_KEY, 'very-private')
      await finish(back.id)
      assert.equal((await history()).needs_deployment, true)

      // A push has nothing of the project until it starts.
      const push = randomUUID()
      await pool.query(
        'INSERT INTO service_runs(id,revision,connector_id,request_key,requested_by) VALUES($1,$2,$3,$4,$5)',
        [push, revision, host, randomUUID(), admin],
      )
      const pushed = await claim()
      assert.equal(pushed.id, push)
      assert.equal(pushed.config.runtime.environment.API_KEY, 'newer-value')
      await finish(push)

      // Pasting replaces a value only when that was asked for.
      const paste = {
        ...add,
        variables: [
          { name: 'API_KEY', value: 'pasted' },
          { name: 'EXTRA', value: '1' },
        ],
        apps: [],
      }
      assert.equal((await call('/variables', 'POST', paste)).status, 409)
      assert.equal(
        (await call('/variables', 'POST', { ...paste, replace: ['API_KEY'] }))
          .status,
        201,
      )
      assert.deepEqual((await sharedNow(pool, 'demo', 'web')).environment, {
        API_KEY: 'pasted',
        LEVEL: 'warn',
      })

      // An app that leaves keeps what it got, as its own.
      await transaction(async (client) => {
        const left = await leaveShared(client, 'demo', 'web')
        await client.query(
          "UPDATE services SET project_slug='other',slug='site' WHERE project_slug='demo' AND slug='web'",
        )
        await left.keep('other', 'site')
      })
      const moved = (
        await pool.query(
          "SELECT encrypted_config FROM service_revisions WHERE project='other' AND service='site'",
        )
      ).rows[0]
      assert.deepEqual(unseal(moved.encrypted_config).runtime.environment, {
        API_KEY: 'pasted',
        LEVEL: 'debug',
      })
      assert.deepEqual((await sharedNow(pool, 'other', 'site')).environment, {})

      assert.equal((await call('/variables/EXTRA', 'DELETE')).status, 200)
      assert.equal((await call('/variables/EXTRA', 'DELETE')).status, 404)
      await pool.query("DELETE FROM services WHERE slug='worker'")
      assert.equal(
        (await pool.query('SELECT 1 FROM project_variable_apps')).rowCount,
        0,
      )
      await pool.query("DELETE FROM projects WHERE slug='demo'")
      assert.equal(
        (await pool.query('SELECT 1 FROM project_variables')).rowCount,
        0,
      )
    } finally {
      await pool.end()
      await db.query(`DROP SCHEMA ${schema} CASCADE`)
      await db.end()
    }
  },
)
