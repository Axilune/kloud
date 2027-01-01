import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import pg from 'pg'

test(
  'an app or database moves with everything it has, or not at all',
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const adminDb = new pg.Pool({
      connectionString: process.env.TEST_DATABASE_URL,
    })
    const schema = `moves_${randomUUID().replaceAll('-', '')}`
    await adminDb.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', `-c search_path=${schema}`)
    process.env.DATABASE_URL = url.href
    process.env.PLATFORM_ENCRYPTION_KEY = 'cd'.repeat(32)
    const { pool } = await import('./db.js'),
      { migrate } = await import('./migrate.js'),
      { app } = await import('./app.js'),
      { seal, unseal } = await import('./platform-secrets.js'),
      { platformConfigSchema } = await import('@kloud/protocol/platform'),
      { registerRpc, acceptRpc } = await import('./connector-rpc.js'),
      { finishMoves } = await import('./moves.js'),
      { exceptionFor, resolveGitSource } = await import('./git-connections.js'),
      { token, digest, publicOrigin } = await import('./security.js')
    const sessions = { danny: token(), friend: token(), helper: token() }
    type Who = keyof typeof sessions
    const people = {
      danny: randomUUID(),
      friend: randomUUID(),
      helper: randomUUID(),
    }
    const host = randomUUID(),
      hidden = randomUUID(),
      space = randomUUID(),
      connection = randomUUID(),
      personal = randomUUID(),
      database = randomUUID(),
      place = randomUUID(),
      worker = token()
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
          'content-type': 'application/json',
          cookie: `session=${sessions[who]}`,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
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
    // The server, which only remembers what it was asked.
    let asked: any[] = []
    let broken: string | undefined
    let inspection: any = {
      containers: 1,
      running: 1,
      problems: [],
      volumes: ['uploads'],
      memory: 1000,
      compose: false,
    }
    const socket = Object.assign(new EventEmitter(), {
      readyState: 1,
      send(text: string) {
        const message = JSON.parse(text)
        const operation = message.operation ?? message
        asked.push(operation)
        queueMicrotask(() =>
          acceptRpc(host, {
            id: message.id,
            ...(broken === operation.action
              ? { error: 'Docker is gone' }
              : {
                  result:
                    operation.action === 'move-inspect'
                      ? inspection
                      : { ok: true },
                }),
          }),
        )
      },
    })
    const config = (networks: string[] = []) =>
      platformConfigSchema.parse({
        connector_id: host,
        source: {
          type: 'github',
          config: {
            kind: 'dockerfile',
            repository: 'danny/shop',
            repository_id: '77',
            connection_id: connection,
            provider_url: 'https://github.com',
            branch: 'main',
            build_file: 'Dockerfile',
            context: '.',
            service: 'app',
            connector_id: host,
            container_name: 'kloud-shop-web',
            enabled: true,
          },
        },
        runtime: {
          environment: { SECRET: 'kept' },
          networks,
          volumes: [
            { source: 'uploads', target: '/data', readOnly: false },
            { source: 'not-its-own', target: '/x', readOnly: false },
          ],
          ports: [],
        },
      })
    const state = async () =>
      JSON.stringify(
        await Promise.all(
          [
            'services',
            'service_revisions',
            'deployments',
            'projects',
            'service_domains',
            'space_usage',
            'git_repository_bindings',
            'git_connection_apps',
            'app_moves',
            'database_resources',
            'database_grants',
            'metrics',
          ].map(
            async (name) =>
              (await pool.query(`SELECT t::text FROM ${name} t ORDER BY 1`))
                .rows,
          ),
        ),
      )
    try {
      await migrate()
      await migrate()
      registerRpc(host, socket as any)
      for (const who of ['danny', 'friend', 'helper'] as const) {
        await pool.query(
          'INSERT INTO users(id,username,admin) VALUES($1,$2,$3)',
          [people[who], who, who === 'danny'],
        )
        await pool.query(
          "INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,now()+interval '1 hour')",
          [digest(sessions[who]), people[who]],
        )
      }
      for (const [id, name, secret] of [
        [host, 'Cloud', worker],
        [hidden, 'Home', token()],
      ])
        await pool.query(
          "INSERT INTO connectors(id,name,token,docker_seen,seen,capabilities) VALUES($1,$2,$3,now(),now(),ARRAY['deploy','rollout-v1','static-v1','restricted-v1','runtime','move-v1','postgres','proxy'])",
          [id, name, digest(secret!)],
        )
      await pool.query('INSERT INTO spaces(id,name,limits) VALUES($1,$2,$3)', [
        space,
        'Friends',
        {
          trusted: false,
          servers: [host],
          memory_mb: 1024,
          cpus: 2,
          domains: ['friends.example.com'],
          own_domains: false,
          ports: null,
        },
      ])
      await pool.query(
        'INSERT INTO space_members(space,user_id) VALUES($1,$2)',
        [space, people.friend],
      )
      await pool.query(
        "INSERT INTO projects(slug,name,space) VALUES('shop','Shop',NULL),('tools','Tools',NULL),('wiki-1','Wiki',$1)",
        [space],
      )
      await pool.query(
        "INSERT INTO memberships(user_id,project_slug,role) VALUES($1,'wiki-1','admin'),($2,'shop','member'),($3,'shop','admin')",
        [people.friend, people.helper, people.danny],
      )
      await pool.query(
        "INSERT INTO services(project_slug,slug,name,type) VALUES('shop','web','Shop','application'),('tools','web','Taken','application')",
      )
      await pool.query(
        "INSERT INTO service_grants(user_id,project_slug,capability,service) VALUES($1,'shop','deploy','web')",
        [people.helper],
      )
      const revision = randomUUID()
      await pool.query(
        "INSERT INTO service_revisions(id,project,service,encrypted_config,source_label,connector_id) VALUES($1,'shop','web',$2,'danny/shop',$3)",
        [revision, seal(config(['kloud-db-shop'])), host],
      )
      await pool.query(
        "INSERT INTO service_runs(id,revision,connector_id,request_key,status,requested_by) VALUES($1,$2,$3,$1,'succeeded',$4)",
        [randomUUID(), revision, host, people.danny],
      )
      await pool.query(
        "INSERT INTO deployments(id,project,application,connector_id,config,webhook_secret,service_revision) VALUES($1,'shop','web',$2,$3,'x',$4)",
        [
          randomUUID(),
          host,
          { ...(config().source as any).config, enabled: true },
          revision,
        ],
      )
      await pool.query(
        "INSERT INTO git_connections(id,name,provider,origin,owner,encrypted_credentials,identity) VALUES($1,'Danny on GitHub','github','https://github.com',$2,$3,'{}'),($4,'Other','github','https://github.com',$2,$3,'{}')",
        [connection, people.danny, seal({ token: 'secret-token' }), personal],
      )
      await pool.query(
        "INSERT INTO git_repository_bindings(connection,project,service,repository_id,repository) VALUES($1,'shop','web','77','danny/shop')",
        [connection],
      )
      const domain = randomUUID()
      await pool.query(
        "INSERT INTO service_domains(id,project,service,connector_id,config) VALUES($1,'shop','web',$2,$3)",
        [
          domain,
          host,
          {
            hostname: 'shop.example.com',
            path: '/',
            port: 80,
            container: 'kloud-shop-web',
            https: false,
            redirect: false,
          },
        ],
      )
      await pool.query(
        'INSERT INTO inventory(connector_id,container_id,data) VALUES($1,$2,$3)',
        [
          host,
          'a'.repeat(64),
          {
            name: 'kloud-shop-web',
            state: 'running',
            project: 'shop',
            application: 'web',
            memory: 1000,
            cpu: 1,
          },
        ],
      )

      // Looking changes nothing, and says what is in the way.
      const before = await state()
      const path = '/projects/shop/services/web/move'
      let look = await call('danny', path, 'POST', {
        to: { project: 'wiki-1' },
      })
      assert.equal(look.status, 200, JSON.stringify(look.body))
      assert.equal(look.body.moved, false)
      assert.match(look.body.problems.join(), /shop\.example\.com: Use a name/)
      assert.equal(look.body.git.connection, 'Danny on GitHub')
      assert.equal(look.body.git.can_grant, true)
      assert.match(look.body.changes.join(), /512 MB/)
      assert.match(look.body.changes.join(), /variables and passwords/)
      assert.equal(await state(), before)
      assert.deepEqual(
        asked.map((item) => item.action),
        ['move-inspect'],
      )

      // With a problem nothing happens, whatever the browser sends.
      let result = await call('danny', path, 'POST', {
        to: { project: 'wiki-1' },
        confirm: true,
      })
      assert.equal(result.status, 409)
      assert.equal(await state(), before)

      // Both sides have to be managed by the same person.
      for (const who of ['friend', 'helper'] as const)
        assert.ok(
          [403, 404].includes(
            (
              await call(who, path, 'POST', {
                to: { project: 'wiki-1' },
                confirm: true,
              })
            ).status,
          ),
        )
      assert.equal(await state(), before)

      // Within the organization: new project, same containers.
      asked = []
      result = await call('danny', path, 'POST', {
        to: { project: 'tools' },
        confirm: true,
      })
      assert.equal(result.status, 200, JSON.stringify(result.body))
      assert.deepEqual(result.body, {
        moved: true,
        project: 'tools',
        slug: 'web-2',
        finished: true,
      })
      assert.deepEqual(
        asked.map((item) => item.action),
        ['move-inspect', 'move-attach', 'move-detach'],
      )
      assert.equal(asked[1].project, 'shop')
      assert.deepEqual(asked[1].to, { project: 'tools', guest: false })
      const apps = (await call('danny', '/apps')).body.apps
      const moved = apps.find((item: any) => item.slug === 'web-2')
      assert.equal(moved.project, 'tools')
      assert.equal(moved.memory, 1000)
      assert.equal(moved.addresses[0].label, 'shop.example.com')
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM service_runs r JOIN service_revisions v ON v.id=r.revision WHERE v.project='tools' AND v.service='web-2'",
          )
        ).rows[0].n,
        1,
      )
      const saved = unseal(
        (
          await pool.query(
            "SELECT encrypted_config FROM service_revisions WHERE project='tools' AND service='web-2'",
          )
        ).rows[0].encrypted_config,
      )
      assert.deepEqual(saved.runtime.networks, ['kloud-db-tools'])
      assert.equal(saved.runtime.environment.SECRET, 'kept')
      assert.equal(
        (await pool.query('SELECT * FROM service_grants')).rowCount,
        0,
      )
      // Shared with this app by its owner, in the same space.
      assert.equal(
        (
          await pool.query(
            "SELECT 1 FROM git_repository_bindings WHERE project='tools' AND service='web-2'",
          )
        ).rowCount,
        1,
      )
      // The name of its containers is taken until it is gone.
      const again = await call('danny', '/projects/shop/services', 'POST', {
        slug: 'web',
        name: 'New',
        description: '',
        type: 'application',
      })
      assert.equal(again.status, 409)

      // Into the space of a friend, once its domain fits.
      await pool.query(
        "UPDATE service_domains SET config=jsonb_set(config,'{hostname}','\"shop.friends.example.com\"')",
      )
      const second = '/projects/tools/services/web-2/move'
      // A server that fails halfway leaves the records as they were.
      const tools = await state()
      broken = 'move-attach'
      result = await call('danny', second, 'POST', {
        to: { space },
        git: 'keep',
        confirm: true,
      })
      assert.equal(result.status, 502)
      assert.equal(
        (await pool.query('SELECT committed FROM app_moves')).rows[0].committed,
        false,
      )
      broken = undefined
      await pool.query("UPDATE app_moves SET updated=now()-interval '1 hour'")
      asked = []
      await finishMoves()
      assert.deepEqual(
        asked.map((item) => [item.action, item.to.project]),
        [
          ['move-attach', 'tools'],
          ['move-detach', 'tools'],
        ],
      )
      assert.equal(await state(), tools)

      asked = []
      result = await call('danny', second, 'POST', {
        to: { space },
        git: 'keep',
        confirm: true,
      })
      assert.equal(result.status, 200, JSON.stringify(result.body))
      const home = result.body.project as string
      assert.match(home, /^web-2-[0-9a-f]{10}$/)
      assert.equal(asked.at(-1).limits.memory_mb, 512)
      assert.deepEqual(asked.at(-1).to, { project: home, guest: true })
      const list = (await call('friend', '/apps')).body.apps
      assert.deepEqual(
        list.map((item: any) => item.name),
        ['Shop'],
      )
      // Only storage that it really uses came along under its old name.
      assert.deepEqual(
        (
          await pool.query(
            'SELECT storage FROM services WHERE project_slug=$1',
            [home],
          )
        ).rows[0].storage,
        { uploads: 'uploads' },
      )

      // The connection serves this app and nothing else there.
      const service = result.body.slug as string
      assert.ok(await exceptionFor(pool, home, service, connection))
      const seen = (path: string) => call('friend', path)
      assert.deepEqual(
        (
          await seen(`/projects/${home}/git-connections?service=${service}`)
        ).body.map((item: any) => item.id),
        [connection],
      )
      await pool.query(
        "INSERT INTO services(project_slug,slug,name,type) VALUES('wiki-1','web','Wiki','application')",
      )
      assert.deepEqual(
        (await seen('/projects/wiki-1/git-connections?service=web')).body,
        [],
      )
      assert.deepEqual((await seen('/git-exceptions')).body, [])
      const git = (config().source as any).config
      await assert.rejects(
        resolveGitSource(pool, 'wiki-1', 'web', git),
        /owner|revoked/,
      )
      await assert.rejects(
        resolveGitSource(pool, home, service, { ...git, repository_id: '78' }),
        /delegation was revoked/,
      )
      // Jobs carry the old name for the container, and the new network.
      const run = randomUUID()
      await pool.query(
        'UPDATE service_revisions SET encrypted_config=$2 WHERE project=$1',
        [
          home,
          seal({
            ...config(),
            source: { type: 'image', image: 'nginx:alpine' },
          }),
        ],
      )
      await pool.query(
        'INSERT INTO service_runs(id,revision,connector_id,request_key,requested_by) VALUES($1,$2,$3,$1,$4)',
        [run, revision, host, people.friend],
      )
      const job = await claim()
      assert.equal(job.id, run)
      assert.equal(job.project, 'shop')
      assert.equal(job.service, 'web')
      assert.equal(job.network, home)
      assert.deepEqual(job.storage, { uploads: 'uploads' })
      await pool.query("UPDATE service_runs SET status='succeeded'")

      const exceptions = (await call('danny', '/git-exceptions')).body
      assert.equal(exceptions[0].space, 'Friends')
      assert.equal(
        (
          await call(
            'friend',
            `/git-exceptions/${connection}/${home}/${service}`,
            'DELETE',
          )
        ).status,
        404,
      )
      assert.equal(
        (
          await call(
            'danny',
            `/git-exceptions/${connection}/${home}/${service}`,
            'DELETE',
          )
        ).status,
        200,
      )
      assert.equal(
        await exceptionFor(pool, home, service, connection),
        undefined,
      )

      // The friend cannot bring it into the organization.
      for (const to of [{ space: null }, { project: 'tools' }])
        assert.ok(
          [403, 404].includes(
            (
              await call(
                'friend',
                `/projects/${home}/services/${service}/move`,
                'POST',
                { to, confirm: true },
              )
            ).status,
          ),
        )
      // Danny can, and the empty project disappears.
      result = await call(
        'danny',
        `/projects/${home}/services/${service}/move`,
        'POST',
        { to: { project: 'shop' }, confirm: true },
      )
      assert.equal(result.status, 200, JSON.stringify(result.body))
      assert.equal(
        (await pool.query('SELECT 1 FROM projects WHERE slug=$1', [home]))
          .rowCount,
        0,
      )
      assert.equal(
        (await pool.query("SELECT 1 FROM space_usage WHERE project<>'wiki-1'"))
          .rowCount,
        0,
      )

      const back = `/projects/shop/services/${result.body.slug}/move`
      // A database: backups and their places come along.
      await pool.query(
        "INSERT INTO database_resources(id,project,slug,name,connector_id,version,encrypted_credentials,engine,state) VALUES($1,'shop','orders','Orders',$2,'8','x','mongodb','ready')",
        [database, host],
      )
      await pool.query(
        "INSERT INTO backup_destinations(id,project,connector_id,name,kind,encrypted_config) VALUES($1,'shop',$2,'Home S3','s3',$3)",
        [place, host, seal({})],
      )
      await pool.query(
        "INSERT INTO backup_policies(id,resource,name,config,enabled) VALUES($1,$2,'Daily',$3,true)",
        [
          randomUUID(),
          database,
          { owner: people.helper, destinations: [{ destination: place }] },
        ],
      )
      const databasePath = `/projects/shop/databases/${database}/move`
      look = await call('danny', databasePath, 'POST', { to: { space } })
      assert.deepEqual(look.body.problems, [])
      assert.match(look.body.changes.join(), /Home S3/)
      result = await call('danny', databasePath, 'POST', {
        to: { space },
        confirm: true,
      })
      assert.equal(result.status, 200, JSON.stringify(result.body))
      assert.equal(asked.at(-1).database, database)
      const kept = (
        await pool.query(
          "SELECT r.runtime_project,p.config->>'owner' AS owner,k.destination FROM database_resources r JOIN backup_policies p ON p.resource=r.id JOIN backup_destination_databases k ON k.resource=r.id WHERE r.id=$1",
          [database],
        )
      ).rows[0]
      assert.deepEqual(kept, {
        runtime_project: 'shop',
        owner: people.danny,
        destination: place,
      })
      // The place itself stays Danny's.
      assert.deepEqual(
        (
          await call(
            'friend',
            `/projects/${result.body.project}/databases/destinations/list`,
          )
        ).body,
        [],
      )
      // No room for another one.
      inspection = { ...inspection, memory: 900 * 1024 * 1024 }
      await pool.query(
        'UPDATE spaces SET limits=limits||\'{"memory_mb":4096}\'',
      )
      look = await call('danny', back, 'POST', {
        to: { space },
      })
      assert.equal(look.status, 200, JSON.stringify(look.body))
      assert.match(look.body.problems.join(), /900 MB/)
    } finally {
      await pool.end()
      await adminDb.query(`DROP SCHEMA ${schema} CASCADE`)
      await adminDb.end()
    }
  },
)
