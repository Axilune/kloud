import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHmac, generateKeyPairSync, randomUUID } from 'node:crypto'
import pg from 'pg'

test(
  'a deployment adds the webhook by itself, and pushes outside the watch paths are skipped',
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL })
    const schema = `hooks_${randomUUID().replaceAll('-', '')}`
    await db.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', `-c search_path=${schema}`)
    process.env.DATABASE_URL = url.href
    process.env.PLATFORM_ENCRYPTION_KEY = 'ac'.repeat(32)
    process.env.PUBLIC_ORIGIN = 'https://kloud.example.com'
    const { pool } = await import('./db.js')
    const { migrate } = await import('./migrate.js')
    const { app } = await import('./app.js')
    const { digest, token, publicOrigin } = await import('./security.js')
    const { seal } = await import('./platform-secrets.js')
    const { unreachableFromGithub } = await import('./github-reach.js')
    const admin = randomUUID(),
      session = token(),
      host = randomUUID(),
      machine = token(),
      connection = randomUUID()
    const base = '/projects/demo/services/web'
    const request = async (path: string, method = 'GET', body?: unknown) => {
      const answer = await app.request(path, {
        method,
        headers: {
          origin: publicOrigin,
          cookie: `session=${session}`,
          'content-type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      return { status: answer.status, body: (await answer.json()) as any }
    }
    // GitHub, with its webhooks and a switch to refuse or break them.
    const originalFetch = globalThis.fetch
    let refuse = 0
    const hooks: any[] = [
      { id: 1, config: { url: 'https://elsewhere.example.com/hook' } },
    ]
    const pings: number[] = []
    let appHook: any = { url: '' }
    const key = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    }).privateKey.export({ type: 'pkcs8', format: 'pem' })
    const changes: string[] = []
    globalThis.fetch = async (input, options) => {
      const path = String(input).replace('https://api.github.com', '')
      const method = options?.method ?? 'GET'
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status })
      if (path.endsWith('/access_tokens'))
        return json({ token: 'installation-token' }, 201)
      if (path === '/app/installations/5')
        return json({ id: 5, app_id: 7, account: { login: 'org', id: 1 } })
      if (path === '/app-manifests/made/conversions')
        return json({ id: 7, slug: 'new-kloud', pem: key, webhook_secret: 'n' })
      if (path === '/app')
        return json({
          slug: 'old-kloud',
          owner: { login: 'org', type: 'Organization' },
        })
      if (path === '/app/hook/config') {
        if (method === 'PATCH') appHook = JSON.parse(String(options!.body))
        return json(appHook)
      }
      assert.equal(
        (options?.headers as Record<string, string>).authorization,
        'Bearer installation-token',
      )
      if (path === '/repos/org/mono')
        return json({
          id: 99,
          full_name: 'org/mono',
          default_branch: 'main',
          private: true,
        })
      if (!path.startsWith('/repos/org/mono/hooks')) return json({}, 404)
      if (refuse) return json({}, refuse)
      const id = Number(/hooks\/(\d+)/.exec(path)?.[1])
      if (path.endsWith('/pings')) {
        pings.push(id)
        return new Response(null, { status: 204 })
      }
      if (method === 'GET') return json(hooks)
      changes.push(method)
      if (method === 'DELETE') {
        hooks.splice(
          hooks.findIndex((hook) => hook.id === id),
          1,
        )
        return new Response(null, { status: 204 })
      }
      const body = JSON.parse(String(options!.body))
      if (method === 'POST') hooks.push({ id: hooks.length + 1, ...body })
      else
        Object.assign(
          hooks.find((hook) => hook.id === id),
          body,
        )
      return json({})
    }
    const source = (more: object = {}) => ({
      connector_id: host,
      source: {
        type: 'github',
        config: {
          connector_id: host,
          container_name: 'kloud-demo-web',
          connection_id: connection,
          repository_id: '99',
          provider_url: 'https://github.com',
          repository: 'org/mono',
          branch: 'main',
          kind: 'dockerfile',
          build_file: 'Dockerfile',
          context: '.',
          service: 'app',
          enabled: true,
          managed: true,
          watch_paths: ['apps/web/**', '!**/*.md'],
          ...more,
        },
      },
      runtime: {},
    })
    let previous: string | undefined
    const deploy = async (more?: object) => {
      const saved = await request(`${base}/configuration`, 'PUT', {
        config: source(more),
        ...(previous ? { previous } : {}),
      })
      assert.equal(saved.status, 201, JSON.stringify(saved.body))
      previous = saved.body.id
      const answer = await request(`${base}/deploy`, 'POST', {
        revision: previous,
        request_key: randomUUID(),
        commit: 'a'.repeat(40),
      })
      assert.equal(answer.status, 202, JSON.stringify(answer.body))
    }
    const state = async () =>
      (await pool.query("SELECT * FROM deployments WHERE application='web'"))
        .rows[0]
    try {
      await migrate()
      await pool.query(
        "INSERT INTO users(id,username,admin) VALUES($1,'admin',true)",
        [admin],
      )
      await pool.query(
        "INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,now()+interval '1 hour')",
        [digest(session), admin],
      )
      await pool.query(
        "INSERT INTO projects(slug,name) VALUES('demo','Demo'); INSERT INTO services(project_slug,slug,name,type) VALUES('demo','web','Web','application')",
      )
      await pool.query(
        "INSERT INTO connectors(id,name,token,capabilities) VALUES($1,'host',$2,ARRAY['deploy','rollout-v1'])",
        [host, digest(machine)],
      )
      await pool.query(
        `INSERT INTO git_connections(id,project,name,provider,origin,owner,encrypted_credentials,identity) VALUES($1,'demo','App','github_app','https://github.com',$2,$3,'{"app_id":"1","installation_id":2}')`,
        [
          connection,
          admin,
          seal({ app_id: '1', private_key: key, installation_id: 2 }),
        ],
      )

      // A webhook that cannot be added never stops the deployment.
      refuse = 500
      await deploy()
      assert.equal((await state()).webhook_mode, 'unconfigured')
      assert.match((await state()).webhook_error, /tries again/)
      assert.equal((await state()).config.enabled, false)
      refuse = 403
      await deploy()
      assert.equal((await state()).webhook_mode, 'manual')
      assert.match((await state()).webhook_error, /read and write access/)
      assert.equal(hooks.length, 1)

      // Allowed again, so the next deployment adds it and pushes work.
      refuse = 0
      await deploy()
      const ready = await state()
      assert.equal(ready.webhook_mode, 'automatic')
      assert.equal(ready.webhook_error, null)
      assert.equal(ready.config.enabled, true)
      assert.equal(ready.webhook_seen, null)
      assert.equal(hooks.length, 2)
      assert.equal(
        hooks[1].config.url,
        `https://kloud.example.com/api/hooks/github/${ready.id}`,
      )
      assert.equal(hooks[1].config.secret, ready.webhook_secret)
      assert.deepEqual(hooks[1].events, ['push'])
      await deploy()
      assert.deepEqual(changes, ['POST'], 'what works is left alone')

      const send = async (
        event: string,
        payload: object,
        secret = ready.webhook_secret,
      ) => {
        const body = JSON.stringify(payload)
        const answer = await app.request(`/hooks/github/${ready.id}`, {
          method: 'POST',
          headers: {
            'x-github-event': event,
            'x-github-delivery': randomUUID(),
            'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
          },
          body,
        })
        return { status: answer.status, body: (await answer.json()) as any }
      }
      assert.equal((await send('ping', {}, 'wrong')).status, 401)
      assert.equal((await state()).webhook_seen, null)
      assert.equal((await send('ping', {})).status, 200)
      assert.ok((await state()).webhook_seen)

      const push = (after: string, paths: string[], more: object = {}) =>
        send('push', {
          ref: 'refs/heads/main',
          before: 'a'.repeat(40),
          after: after.repeat(40),
          created: false,
          forced: false,
          deleted: false,
          repository: { id: 99, full_name: 'org/mono' },
          head_commit: { message: `Change ${after}` },
          commits: [
            {
              id: after.repeat(40),
              added: [],
              modified: paths,
              removed: [],
            },
          ],
          ...more,
        })
      assert.equal((await push('b', ['apps/web/a.ts'])).body.queued, true)
      assert.equal((await push('c', ['apps/api/a.ts'])).body.queued, false)
      assert.equal((await push('d', ['apps/web/README.md'])).body.queued, false)
      assert.equal(
        (await push('e', ['apps/api/a.ts'], { forced: true })).body.queued,
        true,
        'a push that does not tell everything deploys',
      )
      const runs = (
        await pool.query(
          'SELECT status,log,finished,started FROM service_runs WHERE commit=$1 OR commit=$2',
          ['c'.repeat(40), 'd'.repeat(40)],
        )
      ).rows
      assert.equal(runs.length, 2)
      for (const run of runs) {
        assert.equal(run.status, 'skipped')
        assert.ok(run.finished)
        assert.equal(run.started, null)
      }
      assert.match(runs[0].log, /apps\/api\/a\.ts/)
      const history = (await request(`${base}/configuration`)).body
      const skipped = history.runs.find(
        (run: any) => run.commit === 'c'.repeat(40),
      )
      assert.match(skipped.reason, /watch paths/)

      // The newest run is skipped, but a failure before it still counts.
      await pool.query(
        "UPDATE service_runs SET status='failed',finished=now(),log='broken' WHERE status='queued'",
      )
      await push('f', ['docs/a.md'])
      const apps = (await request('/apps')).body.apps
      assert.equal(apps[0].deployment, 'failed')

      // Servers never see the watch paths, which older ones would refuse.
      await pool.query(
        "UPDATE service_runs SET status='failed' WHERE status='queued'",
      )
      assert.equal((await push('b', ['apps/web/b.ts'])).body.queued, true)
      const claim = await app.request('/connectors/platform/claim', {
        method: 'POST',
        headers: { authorization: `Bearer ${machine}` },
      })
      const { job } = (await claim.json()) as any
      assert.equal(job.config.source.config.repository, 'org/mono')
      assert.equal('watch_paths' in job.config.source.config, false)

      // Turning it on again repairs a webhook that stopped working.
      await pool.query("UPDATE deployments SET webhook_error='gone'")
      const on = await request(`${base}/automatic-deployment`, 'PUT', {
        enabled: true,
      })
      assert.equal(on.status, 200, JSON.stringify(on.body))
      assert.deepEqual(changes, ['POST', 'PATCH'])
      assert.deepEqual(pings, [2])
      assert.equal(hooks.length, 2)

      // The older GitHub App got the address, and its owner subscribes it to pushes.
      assert.match(
        appHook.url,
        /^https:\/\/kloud\.example\.com\/api\/hooks\/github\/[0-9a-f-]{36}$/,
      )
      const view = (await request('/projects/demo/applications/web/deployment'))
        .body
      assert.equal(view.app_hook, appHook.url)
      assert.equal(view.app_ready, false)
      assert.equal(
        view.app_settings,
        'https://github.com/organizations/org/settings/apps/old-kloud',
      )
      // Another app of the same repository that was never set up for pushes.
      const other = randomUUID(),
        otherRevision = randomUUID()
      await pool.query(
        "INSERT INTO services(project_slug,slug,name,type) VALUES('demo','api','Api','application')",
      )
      await pool.query(
        "INSERT INTO service_revisions(id,project,service,encrypted_config,source_label,connector_id) SELECT $1,'demo','api',encrypted_config,source_label,connector_id FROM service_revisions WHERE id=$2",
        [otherRevision, previous],
      )
      await pool.query(
        `INSERT INTO deployments(id,project,application,connector_id,config,webhook_secret,service_revision,configured_by)
         SELECT $1,'demo','api',connector_id,config||'{"enabled":false,"container_name":"kloud-demo-api","watch_paths":["apps/api"]}','other',$2,configured_by FROM deployments`,
        [other, otherRevision],
      )
      const appPush = async (
        after: string,
        before: string,
        paths: string[],
        more: object = {},
        secret = appHook.secret,
      ) => {
        const body = JSON.stringify({
          ref: 'refs/heads/main',
          before: before.repeat(40),
          after: after.repeat(40),
          repository: { id: 99, full_name: 'org/mono' },
          installation: { id: 2 },
          commits: [
            { id: after.repeat(40), added: paths, modified: [], removed: [] },
          ],
          ...more,
        })
        const answer = await app.request(
          new URL(appHook.url).pathname.replace('/api', ''),
          {
            method: 'POST',
            headers: {
              'x-github-event': 'push',
              'x-github-delivery': randomUUID(),
              'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
            },
            body,
          },
        )
        return { status: answer.status, body: (await answer.json()) as any }
      }
      const count = async (commit: string, service = 'web') =>
        (
          await pool.query(
            "SELECT 1 FROM service_runs r JOIN service_revisions v ON v.id=r.revision WHERE r.commit=$1 AND v.service=$2 AND r.status<>'skipped'",
            [commit.repeat(40), service],
          )
        ).rowCount
      assert.equal((await appPush('1', '0', [], {}, 'wrong')).status, 401)
      assert.equal(
        (await appPush('1', 'a', ['apps/web/a'], { installation: { id: 3 } }))
          .body.apps,
        0,
        'another installation is not this connection',
      )
      // The repository told first, and then the app.
      assert.equal(
        (await push('2', ['apps/web/a'], { before: '1'.repeat(40) })).body
          .queued,
        true,
      )
      assert.equal(
        (await appPush('2', '1', ['apps/web/a', 'apps/api/a'])).body.apps,
        1,
        'only the app that did not hear of it yet',
      )
      assert.equal(await count('2'), 1)
      assert.equal(await count('2', 'api'), 1)
      // The app told first, and both at the same time.
      assert.equal((await appPush('3', '2', ['apps/web/a'])).body.apps, 1)
      assert.equal(
        (await push('3', ['apps/web/a'], { before: '2'.repeat(40) })).body
          .queued,
        false,
      )
      await Promise.all([
        push('4', ['apps/web/a'], { before: '3'.repeat(40) }),
        appPush('4', '3', ['apps/web/a']),
      ])
      assert.equal(await count('3'), 1)
      assert.equal(await count('4'), 1)
      assert.equal(await count('3', 'api'), 0, 'watch paths count for each app')

      // From now on the webhook in the repository is not needed.
      assert.equal((await state()).webhook_mode, 'app')
      await deploy()
      assert.deepEqual(
        hooks.map((hook) => hook.id),
        [1],
        'the webhook of somebody else stays',
      )
      assert.equal(changes.at(-1), 'DELETE')
      const quiet = changes.length
      await deploy()
      assert.equal(changes.length, quiet)

      // Switched off, pushes are ignored also after a deployment by hand.
      await request(`${base}/automatic-deployment`, 'PUT', { enabled: false })
      assert.equal((await appPush('5', '4', ['apps/web/a'])).body.apps, 0)
      await deploy()
      assert.equal((await appPush('6', '5', ['apps/web/a'])).body.apps, 0)
      assert.equal(
        (
          await request('/projects/demo/applications/web/deployment', 'POST', {
            commit: '7'.repeat(40),
          })
        ).status,
        200,
      )
      assert.equal(await count('7'), 1)
      await request(`${base}/automatic-deployment`, 'PUT', { enabled: true })
      assert.equal((await appPush('8', '7', ['apps/web/a'])).body.apps, 1)

      // A GitHub App that Kloud makes sends pushes from the start.
      const started = (
        await request('/integrations/github-app/start', 'POST', { name: 'New' })
      ).body
      assert.deepEqual(started.manifest.default_events, ['push'])
      assert.equal(started.manifest.hook_attributes.active, true)
      const made = (
        await request('/integrations/github-app/finish', 'POST', {
          state: started.state,
          code: 'made',
        })
      ).body
      const finished = await request(
        '/integrations/github-app/finish',
        'POST',
        {
          state: made.state,
          installation_id: 5,
          setup_action: 'install',
        },
      )
      assert.equal(finished.status, 200, JSON.stringify(finished.body))
      const fresh = (
        await pool.query('SELECT * FROM git_connections WHERE id=$1', [
          finished.body.id,
        ])
      ).rows[0]
      assert.equal(fresh.hook_ready, true)
      assert.ok(
        started.manifest.hook_attributes.url.endsWith(
          `/api/hooks/github/${fresh.hook_id}`,
        ),
      )

      assert.equal(unreachableFromGithub('https://kloud.example.com'), null)
      assert.equal(unreachableFromGithub('http://8.8.8.8:8080'), null)
      for (const closed of [
        'http://localhost:5173',
        'http://192.168.1.5',
        'http://100.64.0.3:8080',
        'https://kloud.local',
        'http://server:8080',
        'http://[fd00::1]:8080',
      ])
        assert.match(
          unreachableFromGithub(closed) ?? '',
          /PUBLIC_ORIGIN/,
          closed,
        )
    } finally {
      globalThis.fetch = originalFetch
      await pool.end()
      await db.query(`DROP SCHEMA ${schema} CASCADE`)
      await db.end()
    }
  },
)
