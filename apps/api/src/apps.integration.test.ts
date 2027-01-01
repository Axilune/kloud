import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { appState } from './app-state.js'

const container = (state: string, extra = {}, stale = false) => ({
  stale,
  data: { state, cpu: 0, memory: 0, memoryLimit: null, ...extra },
})
test('an app has one state word', () => {
  assert.equal(appState(null, []), 'new')
  assert.equal(appState('failed', []), 'failed')
  assert.equal(appState('queued', [container('running')]), 'deploying')
  // The previous version keeps running when a deployment fails.
  assert.equal(appState('failed', [container('running')]), 'running')
  assert.equal(appState('succeeded', [container('exited')]), 'stopped')
  assert.equal(
    appState('succeeded', [container('running', {}, true)]),
    'unreachable',
  )
  assert.equal(
    appState('succeeded', [container('running', { health: 'unhealthy' })]),
    'failed',
  )
})

test(
  'the app list, activity and standalone apps stay within what a person may read',
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL })
    const schema = `apps_${randomUUID().replaceAll('-', '')}`
    await db.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', `-c search_path=${schema}`)
    process.env.DATABASE_URL = url.href
    process.env.PLATFORM_ENCRYPTION_KEY = 'a'.repeat(64)
    const { pool } = await import('./db.js'),
      { migrate } = await import('./migrate.js'),
      { app } = await import('./app.js'),
      { sampleMemory } = await import('./apps.js'),
      { seal } = await import('./platform-secrets.js'),
      { token, digest, publicOrigin } = await import('./security.js')
    const sessions = { admin: token(), member: token(), maker: token() }
    const ids = {
      admin: randomUUID(),
      member: randomUUID(),
      maker: randomUUID(),
    }
    const request = async (
      who: keyof typeof ids,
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
      return { status: response.status, body: (await response.json()) as any }
    }
    const names = (result: { body: any }) =>
      result.body.apps
        .map(
          (item: { project: string; slug: string }) =>
            `${item.project}/${item.slug}`,
        )
        .sort()
    try {
      await migrate()
      await migrate()
      for (const who of ['admin', 'member', 'maker'] as const) {
        await pool.query(
          'INSERT INTO users(id,username,admin,capabilities) VALUES($1,$2,$3,$4)',
          [
            ids[who],
            who,
            who === 'admin',
            who === 'maker' ? ['projects.create'] : [],
          ],
        )
        await pool.query(
          "INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,now()+interval '1 hour')",
          [digest(sessions[who]), ids[who]],
        )
      }
      const host = randomUUID(),
        revision = randomUUID()
      await pool.query(`
        INSERT INTO projects(slug,name) VALUES('shop','Shop'),('secret','Secret');
        INSERT INTO services(project_slug,slug,name,type) VALUES('shop','web','Web','application'),('shop','hidden','Hidden','application'),('secret','api','Api','application')`)
      await pool.query(
        "INSERT INTO connectors(id,name,token,docker_seen) VALUES($1,'cloud',$2,now())",
        [host, digest(token())],
      )
      await pool.query(
        "INSERT INTO memberships(user_id,project_slug,role) VALUES($1,'shop','member')",
        [ids.member],
      )
      await pool.query(
        "INSERT INTO service_grants(user_id,project_slug,capability,service) VALUES($1,'shop','read','web')",
        [ids.member],
      )
      for (const [index, [project, application]] of [
        ['shop', 'web'],
        ['shop', 'hidden'],
        ['secret', 'api'],
      ].entries())
        await pool.query(
          'INSERT INTO inventory(connector_id,container_id,data) VALUES($1,$2,$3)',
          [
            host,
            String(index).repeat(64),
            {
              name: `${application}-1`,
              project,
              application,
              state: 'running',
              cpu: 1,
              memory: 1000,
              memoryLimit: 4000,
            },
          ],
        )
      const config = {
        connector_id: host,
        source: { type: 'image', image: 'nginx:alpine' },
        runtime: {
          environment: { PASSWORD: 'do-not-show' },
          ports: [{ host: 25565, container: 80, protocol: 'tcp' }],
        },
      }
      const { platformConfigSchema } = await import('@kloud/protocol/platform')
      await pool.query(
        "INSERT INTO service_revisions(id,project,service,encrypted_config,source_label,connector_id) VALUES($1,'shop','web',$2,'nginx:alpine',$3)",
        [revision, seal(platformConfigSchema.parse(config)), host],
      )
      await pool.query(
        "INSERT INTO service_runs(id,revision,connector_id,request_key,status,requested_by) VALUES($1,$2,$3,$4,'succeeded',$5)",
        [randomUUID(), revision, host, randomUUID(), ids.admin],
      )
      const client = await pool.connect()
      await sampleMemory(client, host)
      await sampleMemory(client, host)
      client.release()

      assert.deepEqual(names(await request('admin', '/apps')), [
        'secret/api',
        'shop/hidden',
        'shop/web',
      ])
      const seen = await request('member', '/apps')
      assert.deepEqual(names(seen), ['shop/web'])
      assert.deepEqual(
        seen.body.projects.map((p: any) => p.slug),
        ['shop'],
      )
      assert.equal(JSON.stringify(seen.body).includes('do-not-show'), false)
      const web = seen.body.apps[0]
      assert.equal(web.state, 'running')
      assert.equal(web.kind, 'Docker image')
      assert.deepEqual(web.addresses, [{ label: 'Port 25565', url: null }])
      assert.deepEqual(web.trend, [1000])
      assert.equal(web.memory_limit, 4000)
      assert.equal(
        (await request('member', '/deployments')).body.deployments.length,
        1,
      )
      assert.equal(
        (await request('maker', '/deployments')).body.deployments.length,
        0,
      )

      // While a deployment runs, its steps and log can be followed.
      const agent = token(),
        run = randomUUID()
      await pool.query(
        'UPDATE connectors SET token=$2,seen=now() WHERE id=$1',
        [host, digest(agent)],
      )
      await pool.query(
        "INSERT INTO service_runs(id,revision,connector_id,request_key,status,requested_by,started) VALUES($1,$2,$3,$4,'running',$5,now())",
        [run, revision, host, randomUUID(), ids.admin],
      )
      const beat = async (body: unknown) =>
        assert.equal(
          (
            await app.request(`/connectors/platform/${run}/heartbeat`, {
              method: 'POST',
              headers: {
                authorization: `Bearer ${agent}`,
                'content-type': 'application/json',
              },
              body: JSON.stringify(body),
            })
          ).status,
          200,
        )
      const latest = async () =>
        (await request('member', '/projects/shop/services/web/configuration'))
          .body.runs[0]
      await beat({})
      await beat({ steps: ['fetch'], log: 'Pulling with do-not-show' })
      await beat({ steps: ['fetch', 'start'], log: 'Pulling with do-not-show' })
      const live = await latest()
      assert.equal(live.log, 'Pulling with [redacted]')
      assert.deepEqual(
        live.steps.map((item: any) => [item.name, item.state]),
        [
          ['queue', 'done'],
          ['fetch', 'done'],
          ['start', 'active'],
          ['check', 'waiting'],
          ['switch', 'waiting'],
        ],
      )
      assert.deepEqual((await request('member', '/attention')).body, [])
      await pool.query(
        "UPDATE service_runs SET status='failed',finished=now(),log=$2 WHERE id=$1",
        [
          run,
          'Pulling\nPort 25565 is taken\n\nDeployment failed. Check host connectivity.',
        ],
      )
      assert.equal((await latest()).steps.at(-1).state, 'failed')
      // The same deployment on its own page, and only for who may see the app.
      const own = await request('member', `/deployments/${run}`)
      assert.equal(own.body.reason, 'Port 25565 is taken')
      assert.equal(own.body.can_deploy, false)
      assert.equal(own.body.server_name, 'cloud')
      assert.equal((await request('maker', `/deployments/${run}`)).status, 404)
      const listed = async (who: 'admin' | 'member' | 'maker', query = '') =>
        (await request(who, `/deployments${query}`)).body
      assert.equal((await listed('maker')).deployments.length, 0)
      assert.deepEqual((await listed('maker')).servers, [])
      assert.ok(
        (await listed('member', '?result=failed')).deployments.some(
          (item: any) => item.id === run,
        ),
      )
      assert.equal(
        (await listed('member', '?result=working')).deployments.length,
        0,
      )
      assert.deepEqual(
        (await request('admin', '/deployments/now')).body.map(
          (item: any) => item.id,
        ),
        [run],
      )
      assert.deepEqual((await request('maker', '/deployments/now')).body, [])
      const [failed] = (await request('member', '/attention')).body
      assert.equal(failed.detail, 'Port 25565 is taken')
      assert.equal(failed.level, 'warning', 'the previous version still runs')
      assert.deepEqual(
        failed.fixes.map((item: any) => item.label),
        ['See the log'],
        'a reader cannot deploy',
      )
      const again = (await request('admin', '/attention')).body.find(
        (item: any) => item.app,
      ).fixes[0]
      assert.deepEqual(again.request.body, { revision })

      // Broken containers of others stay with the people who may see them.
      await pool.query(
        `UPDATE inventory SET data=data||'{"state":"restarting"}' WHERE data->>'application'='api'`,
      )
      const crash = (await request('admin', '/attention')).body.find(
        (item: any) => item.id.startsWith('crash'),
      )
      assert.equal(crash.app.project, 'secret')
      assert.match(crash.fixes[0].request.path, /\/secret\/containers\//)
      assert.equal((await request('member', '/attention')).body.length, 1)
      assert.equal((await request('maker', '/attention')).body.length, 0)

      // Containers that Kloud did not deploy.
      const other = {
        name: 'jellyfin',
        image: 'jellyfin/jellyfin',
        project: null,
        application: null,
        state: 'running',
        ports: [
          { port: 1900, protocol: 'udp' },
          { port: 8096, protocol: 'tcp' },
          { port: 8920, protocol: 'tcp' },
        ],
      }
      await pool.query(
        'INSERT INTO inventory(connector_id,container_id,data) VALUES($1,$2,$3)',
        [host, 'f'.repeat(64), other],
      )
      assert.equal((await request('member', '/found-containers')).status, 403)
      const hidden = (await request('admin', '/found-containers')).body
      assert.equal(hidden.servers[0].discovery, false)
      assert.deepEqual(hidden.containers, [])
      await pool.query('UPDATE connectors SET discovery=true')
      const found = (await request('admin', '/found-containers')).body
      assert.deepEqual(
        found.containers.map((item: any) => [item.name, item.suggested_port]),
        [['jellyfin', 8096]],
      )
      await pool.query("UPDATE connectors SET seen=now()-interval '1 hour'")
      assert.equal(
        (await request('admin', '/attention')).body[0].id,
        `server:${host}`,
      )

      const body = { slug: 'shop', name: 'Little shop', type: 'application' }
      assert.equal((await request('member', '/apps', 'POST', body)).status, 403)
      const made = await request('maker', '/apps', 'POST', body)
      assert.equal(made.status, 201)
      assert.deepEqual(made.body, { project: 'shop-2', slug: 'shop' })
      assert.deepEqual(names(await request('maker', '/apps')), ['shop-2/shop'])
      assert.deepEqual(names(await request('member', '/apps')), ['shop/web'])
      const database = {
        slug: 'notes',
        name: 'Notes',
        type: 'database',
        connector_id: host,
        request_key: randomUUID(),
      }
      assert.equal(
        (await request('maker', '/apps', 'POST', database)).status,
        409,
        'the server does not manage databases yet',
      )
      await pool.query(
        "UPDATE connectors SET capabilities=ARRAY['postgres','database-versions-v1']",
      )
      const created = await request('maker', '/apps', 'POST', database)
      assert.equal(created.status, 201, JSON.stringify(created.body))
      assert.deepEqual(names(await request('maker', '/apps')), [
        'notes/notes',
        'shop-2/shop',
      ])
      assert.equal(
        (await request('maker', '/projects/shop-2/services/shop', 'DELETE'))
          .status,
        200,
      )
      assert.equal(
        (await pool.query("SELECT 1 FROM projects WHERE slug='shop-2'"))
          .rowCount,
        0,
      )
      assert.equal(
        (await request('admin', '/projects/shop/services/hidden', 'DELETE'))
          .status,
        200,
      )
      assert.equal(
        (await pool.query("SELECT 1 FROM projects WHERE slug='shop'")).rowCount,
        1,
      )
    } finally {
      await pool.end()
      await db.query(`DROP SCHEMA ${schema} CASCADE`)
      await db.end()
    }
  },
)
