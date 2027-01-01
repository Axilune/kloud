import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'

test(
  'a friend hosts their own apps and reaches nothing else',
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL })
    const schema = `spaces_${randomUUID().replaceAll('-', '')}`
    await db.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', `-c search_path=${schema}`)
    process.env.DATABASE_URL = url.href
    process.env.PLATFORM_ENCRYPTION_KEY = 'a'.repeat(64)
    const { pool } = await import('./db.js'),
      { migrate } = await import('./migrate.js'),
      { app } = await import('./app.js'),
      { seal } = await import('./platform-secrets.js'),
      { platformConfigSchema } = await import('@kloud/protocol/platform'),
      { token, digest, publicOrigin } = await import('./security.js')
    const people = ['owner', 'friend', 'stranger'] as const
    type Person = (typeof people)[number]
    const sessions = Object.fromEntries(
      people.map((who) => [who, token()]),
    ) as Record<Person, string>
    const ids = Object.fromEntries(
      people.map((who) => [who, randomUUID()]),
    ) as Record<Person, string>
    const send = async (
      headers: Record<string, string>,
      path: string,
      method: string,
      body?: unknown,
    ) => {
      const response = await app.request(path, {
        method,
        headers: {
          origin: publicOrigin,
          'content-type': 'application/json',
          ...headers,
        },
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
    ) => send({ cookie: `session=${sessions[who]}` }, path, method, body)
    const refused = async (
      expected: number,
      pattern: RegExp,
      ...args: Parameters<typeof request>
    ) => {
      const result = await request(...args)
      assert.equal(result.status, expected, `${args[1]}: ${result.text}`)
      assert.match(result.text, pattern)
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
      const shared = randomUUID(),
        hidden = randomUUID(),
        old = randomUUID(),
        workers = { shared: token(), hidden: token(), old: token() }
      const capabilities = [
        'deploy',
        'rollout-v1',
        'static-v1',
        'proxy',
        'forwarding',
        'postgres',
        'database-versions-v1',
        'runtime',
        'cloudflare-v1',
      ]
      for (const [id, name, secret, extra] of [
        [shared, 'shared-server', workers.shared, ['restricted-v1']],
        [hidden, 'hidden-server', workers.hidden, ['restricted-v1']],
        [old, 'old-server', workers.old, []],
      ] as const)
        await pool.query(
          'INSERT INTO connectors(id,name,host,token,docker_seen,seen,discovery,private_addresses,capabilities) VALUES($1,$2,$3,$4,now(),now(),true,$5,$6)',
          [
            id,
            name,
            `private-host-${name}`,
            digest(secret),
            JSON.stringify(['10.9.8.7']),
            [...capabilities, ...extra],
          ],
        )
      const claim = (secret: string, path = 'platform') =>
        send(
          { authorization: `Bearer ${secret}` },
          `/connectors/${path}/claim`,
          'POST',
          {},
        )

      // Everything the owner runs, on the same server.
      const secretContainer = 'd'.repeat(64),
        ownerRevision = randomUUID(),
        ownerDomain = randomUUID(),
        ownerListener = randomUUID(),
        ownerRun = randomUUID(),
        connection = randomUUID()
      await pool.query(
        `INSERT INTO projects(slug,name) VALUES('ownerprod','Ownerprod')`,
      )
      await pool.query(
        `INSERT INTO services(project_slug,slug,name,type) VALUES('ownerprod','api','Ownerprod api','application')`,
      )
      await pool.query(
        'INSERT INTO inventory(connector_id,container_id,data) VALUES($1,$2,$3)',
        [
          shared,
          secretContainer,
          {
            name: 'kloud-ownerprod-api',
            project: 'ownerprod',
            application: 'api',
            state: 'running',
            cpu: 1,
            memory: 1,
            memoryLimit: null,
          },
        ],
      )
      const imageConfig = (connector: string, runtime = {}) => ({
        connector_id: connector,
        source: { type: 'image', image: 'nginx:alpine' },
        runtime,
        deployment: {
          strategy: 'stop-first',
          allowDowntime: true,
          compatibilityReviewed: false,
          readiness: { timeoutSeconds: 60 },
          stopGraceSeconds: 10,
        },
      })
      await pool.query(
        "INSERT INTO service_revisions(id,project,service,encrypted_config,source_label,connector_id) VALUES($1,'ownerprod','api',$2,'ownerprod-label',$3)",
        [
          ownerRevision,
          seal(
            platformConfigSchema.parse({
              connector_id: shared,
              source: { type: 'image', image: 'nginx:alpine' },
              runtime: { environment: { KEY: 'ownerprod-secret' } },
            }),
          ),
          shared,
        ],
      )
      await pool.query(
        "INSERT INTO service_runs(id,revision,connector_id,request_key,status,log,requested_by) VALUES($1,$2,$3,$4,'succeeded','ownerprod log',$5)",
        [ownerRun, ownerRevision, shared, randomUUID(), ids.owner],
      )
      await pool.query(
        "INSERT INTO service_domains(id,project,service,connector_id,config) VALUES($1,'ownerprod','api',$2,$3)",
        [
          ownerDomain,
          shared,
          {
            hostname: 'www.owner.example',
            path: '/',
            port: 80,
            container: 'kloud-ownerprod-api',
            https: false,
            redirect: false,
          },
        ],
      )
      await pool.query(
        "INSERT INTO service_listeners(id,project,service,connector_id,config,actor) VALUES($1,'ownerprod','api',$2,$3,$4)",
        [
          ownerListener,
          shared,
          {
            enabled: true,
            port: 25000,
            protocol: 'tcp',
            bind_address: '0.0.0.0',
          },
          ids.owner,
        ],
      )
      await pool.query(
        "INSERT INTO git_connections(id,project,name,provider,origin,owner,encrypted_credentials,identity,project_access,all_projects) VALUES($1,'ownerprod','ownerprod github','github','https://github.com',NULL,$2,'{}',true,true)",
        [connection, seal({ token: 'ownerprod-token' })],
      )

      // The owner makes a space and gives it to the friend.
      const limits = {
        servers: [shared, old],
        memory_mb: 1024,
        cpus: 2,
        domains: ['friend.owner.example'],
        own_domains: true,
        ports: { from: 26000, to: 26010 },
      }
      await refused(403, /permission/, 'friend', '/spaces', 'POST', {
        name: 'Mine',
        limits,
      })
      const space = (
        await request('owner', '/spaces', 'POST', { name: 'Friend', limits })
      ).body.id as string
      assert.equal(
        (
          await request('owner', `/spaces/${space}/members`, 'POST', {
            person: 'friend',
          })
        ).status,
        201,
      )
      const invited = await request(
        'owner',
        `/spaces/${space}/members`,
        'POST',
        { person: 'newcomer' },
      )
      assert.match(invited.body.enrollmentUrl, /\/enroll/)
      // Adding them again before they accept makes a new link.
      const again = await request('owner', `/spaces/${space}/members`, 'POST', {
        person: 'newcomer',
      })
      assert.equal(again.body.id, invited.body.id)
      assert.match(again.body.enrollmentUrl, /\/enroll/)
      assert.notEqual(again.body.enrollmentUrl, invited.body.enrollmentUrl)
      assert.deepEqual(
        (
          await pool.query(
            "SELECT admin,capabilities FROM users WHERE username='newcomer'",
          )
        ).rows,
        [{ admin: false, capabilities: [] }],
      )

      const body = {
        slug: 'bot',
        name: 'Bot',
        type: 'application',
        space,
      }
      await refused(404, /Space not found/, 'stranger', '/apps', 'POST', body)
      await refused(403, /permission/, 'friend', '/apps', 'POST', {
        ...body,
        space: undefined,
      })
      const project = (await request('friend', '/apps', 'POST', body)).body
        .project as string
      assert.match(project, /^bot-[0-9a-f]{10}$/)
      const base = `/projects/${project}/services/bot`
      const seen = await request('friend', '/apps')
      assert.deepEqual(
        seen.body.apps.map((item: any) => item.project),
        [project],
      )
      assert.equal(seen.body.can_create_project, false)
      assert.deepEqual(seen.body.spaces, [{ id: space, name: 'Friend' }])

      // Only the shared servers, and no private details of them.
      const hosts = await request('friend', `/projects/${project}/hosts`)
      assert.deepEqual(hosts.body.map((host: any) => host.name).sort(), [
        'old-server',
        'shared-server',
      ])
      assert.doesNotMatch(hosts.text, /private-host|10\.9\.8\.7/)
      const save = (config: unknown, previous?: string) =>
        request('friend', `${base}/configuration`, 'PUT', { config, previous })
      for (const [config, reason] of [
        [imageConfig(hidden), /cannot use this server/],
        [imageConfig(old), /Update the connector/],
        [
          imageConfig(shared, { ports: [{ host: 25000, container: 80 }] }),
          /ports 26000 to 26010/,
        ],
        [
          imageConfig(shared, { networks: ['kloud-db-ownerprod'] }),
          /other Docker networks/,
        ],
      ] as const) {
        const result = await save(config)
        assert.equal(result.status >= 400, true, result.text)
        assert.match(result.text, reason)
      }
      const deploy = async (config: unknown, previous?: string) => {
        const saved = await save(config, previous)
        assert.equal(saved.status, 201, saved.text)
        const queued = await request('friend', `${base}/deploy`, 'POST', {
          revision: saved.body.id,
          request_key: randomUUID(),
        })
        assert.equal(queued.status, 202, queued.text)
        return { revision: saved.body.id as string, run: queued.body.id }
      }
      const status = async (run: string) =>
        (
          await pool.query('SELECT status,log FROM service_runs WHERE id=$1', [
            run,
          ])
        ).rows[0]
      const first = await deploy(
        imageConfig(shared, { ports: [{ host: 26000, container: 80 }] }),
      )
      const job = (await claim(workers.shared)).body.job
      assert.equal(job.id, first.run)
      assert.deepEqual(job.guest, {
        memory_mb: 512,
        cpus: 1,
        ports: { from: 26000, to: 26010 },
      })
      await pool.query(
        "UPDATE service_runs SET status='succeeded' WHERE id=$1",
        [first.run],
      )
      // More memory than is left, and limits that changed after queueing.
      const big = await deploy(
        imageConfig(shared, { memoryMb: 2048 }),
        first.revision,
      )
      assert.equal((await claim(workers.shared)).body.job, null)
      assert.match((await status(big.run)).log, /2048 MB.*1024 MB left/)
      const late = await deploy(imageConfig(shared), big.revision)
      await request('owner', `/spaces/${space}`, 'PUT', {
        name: 'Friend',
        limits: { ...limits, servers: [] },
      })
      assert.equal((await claim(workers.shared)).body.job, null)
      assert.match((await status(late.run)).log, /cannot use this server/)
      await request('owner', `/spaces/${space}`, 'PUT', {
        name: 'Friend',
        limits,
      })

      // Databases count towards the same memory.
      const database = (connector: string, slug: string) =>
        request('friend', `/projects/${project}/databases`, 'POST', {
          slug,
          name: slug,
          connector_id: connector,
          request_key: randomUUID(),
        })
      assert.match((await database(hidden, 'one')).text, /cannot use/)
      assert.equal((await database(shared, 'one')).status, 202)
      assert.match((await database(shared, 'two')).text, /0 MB left/)
      assert.deepEqual(
        (await claim(workers.shared, 'recovery')).body.job.guest.memory_mb,
        512,
      )
      await refused(
        403,
        /Ask the person/,
        'friend',
        `/projects/${project}/databases/destinations`,
        'POST',
        {
          name: 'host',
          connector_id: shared,
          config: { kind: 'disk', root: '/etc' },
        },
      )

      // Domains and ports.
      const mine = 'e'.repeat(64)
      await pool.query(
        'INSERT INTO inventory(connector_id,container_id,data) VALUES($1,$2,$3)',
        [
          shared,
          mine,
          {
            name: `kloud-${project}-bot`,
            project,
            application: 'bot',
            state: 'running',
            cpu: 1,
            memory: 1,
            memoryLimit: 1,
          },
        ],
      )
      const domain = (hostname: string, connector = shared, path = '/') =>
        request('friend', `${base}/domains`, 'POST', {
          connector_id: connector,
          config: {
            hostname,
            path,
            port: 80,
            container: `kloud-${project}-bot`,
            https: false,
            redirect: false,
          },
        })
      for (const [hostname, connector, path] of [
        ['www.owner.example', shared, '/steal'],
        ['new.owner.example', shared, '/'],
        ['notfriend.owner.example', shared, '/'],
        ['bot.friend.owner.example', hidden, '/'],
      ] as const) {
        const result = await domain(hostname, connector, path)
        assert.equal(result.status >= 400, true, `${hostname}: ${result.text}`)
      }
      assert.equal((await domain('bot.friend.owner.example')).status, 201)
      assert.equal((await domain('friends-own.example.org')).status, 201)
      const listener = (port: number, connector = shared) =>
        request('friend', `${base}/listeners/${randomUUID()}`, 'PUT', {
          connector_id: connector,
          config: {
            protocol: 'tcp',
            bind_address: '0.0.0.0',
            port,
            container: `kloud-${project}-bot`,
            network: 'bridge',
            target_port: 80,
            sources: [],
            enabled: true,
            application_protocol: 'generic',
          },
        })
      assert.match((await listener(27000)).text, /26000 to 26010/)
      assert.match((await listener(26001, hidden)).text, /cannot use/)
      assert.equal((await listener(26001)).status, 200)

      // Ways around the limits.
      await refused(
        403,
        /Ask the person/,
        'friend',
        `/projects/${project}/containers/${shared}/${mine}/operation`,
        'POST',
        {
          action: 'update',
          settings: {
            cpus: 0,
            memory_mib: 0,
            restart_policy: 'no',
            retry_count: 0,
          },
        },
      )
      await refused(
        403,
        /Ask the person/,
        'friend',
        `/projects/${project}/access/members/${ids.friend}`,
        'PUT',
        { role: 'admin', grants: [] },
      )
      await refused(
        409,
        /must be deployed there/,
        'owner',
        `/admin/containers/${shared}/${'f'.repeat(64)}`,
        'PUT',
        { project, application: 'bot' },
      ).catch(async () => {
        // An unknown container is refused before its project is looked at.
        await pool.query(
          'INSERT INTO inventory(connector_id,container_id,data) VALUES($1,$2,$3)',
          [shared, 'f'.repeat(64), { name: 'loose', state: 'running' }],
        )
        await refused(
          409,
          /must be deployed there/,
          'owner',
          `/admin/containers/${shared}/${'f'.repeat(64)}`,
          'PUT',
          { project, application: 'bot' },
        )
      })
      const git = await request(
        'friend',
        `/projects/${project}/git-connections?service=bot`,
      )
      assert.deepEqual(git.body, [])
      assert.equal(
        (
          await request(
            'friend',
            `/projects/${project}/git-connections/${connection}/repositories?service=bot`,
          )
        ).status,
        403,
      )
      await refused(
        403,
        /github\.com/,
        'friend',
        `/projects/${project}/git-connections`,
        'POST',
        {
          name: 'inside',
          provider: 'forgejo',
          origin: 'https://router.internal',
          service: 'bot',
          token: 'x',
          username: 'x',
        },
      )

      // Every route of the API, with the ids of what the owner runs.
      const values: Record<string, string> = {
        project: 'ownerprod',
        service: 'api',
        application: 'api',
        connector: shared,
        container: secretContainer,
        revision: ownerRevision,
        run: ownerRun,
        user: ids.owner,
        slug: 'ownerprod',
      }
      const byPath = (path: string, name: string) =>
        path.includes('domains')
          ? ownerDomain
          : path.includes('listeners')
            ? ownerListener
            : path.includes('git-connections')
              ? connection
              : (values[name] ?? ownerRevision)
      const routes = new Set(
        app.routes
          .filter(({ method, path }) => method !== 'ALL' && !path.includes('*'))
          .map(({ method, path }) => `${method} ${path}`),
      )
      assert.equal(routes.size > 150, true, `${routes.size} routes`)
      let checked = 0
      for (const route of routes) {
        const [method, path] = route.split(' ') as [string, string]
        // Signing out would end the session that this test uses.
        if (/logout|sessions/.test(path)) continue
        const target = path.replace(/:(\w+)(\{[^}]*\})?/g, (_, name) =>
          byPath(path, name),
        )
        const result = await request(
          'friend',
          `${target}?service=api`,
          method,
          method === 'GET' ? undefined : {},
        )
        assert.doesNotMatch(
          result.text,
          /ownerprod|hidden-server|private-host|10\.9\.8\.7|www\.owner/i,
          `${route} showed something of the owner`,
        )
        if (path.includes(':project')) {
          assert.equal(
            result.status >= 400 && result.status < 500,
            true,
            `${route} answered ${result.status}`,
          )
          checked++
        }
      }
      assert.equal(checked > 60, true, `${checked} project routes`)

      // Leaving the space ends access; the apps stay.
      assert.equal(
        (
          await request(
            'owner',
            `/spaces/${space}/members/${ids.friend}`,
            'DELETE',
          )
        ).status,
        200,
      )
      assert.deepEqual((await request('friend', '/apps')).body.apps, [])
      assert.equal((await request('friend', base)).status, 404)
      assert.equal(
        (await request('owner', `/spaces/${space}`, 'DELETE')).status,
        409,
      )
    } finally {
      await pool.end()
      await db.query(`DROP SCHEMA ${schema} CASCADE`)
      await db.end()
    }
  },
)
