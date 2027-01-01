import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'

test(
  'kept logs, memory limits, volumes and ClickHouse settings',
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL })
    const schema = `usage_${randomUUID().replaceAll('-', '')}`
    await db.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', `-c search_path=${schema}`)
    process.env.DATABASE_URL = url.href
    process.env.PLATFORM_ENCRYPTION_KEY = 'a'.repeat(64)
    const { pool } = await import('./db.js'),
      { migrate } = await import('./migrate.js'),
      { app } = await import('./app.js'),
      { token, digest, publicOrigin } = await import('./security.js')
    const people = ['admin', 'reader', 'other'] as const
    type Who = (typeof people)[number]
    const sessions = { admin: token(), reader: token(), other: token() }
    const ids = {
      admin: randomUUID(),
      reader: randomUUID(),
      other: randomUUID(),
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
      return { status: response.status, body: (await response.json()) as any }
    }
    const worker = token()
    const report = async (body: object, credential = worker) => {
      const response = await app.request('/connectors/ended/report', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${credential}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      })
      return { status: response.status, body: (await response.json()) as any }
    }
    try {
      await migrate()
      for (const who of people) {
        await pool.query(
          'INSERT INTO users(id,username,admin,capabilities) VALUES($1,$2,$3,$4)',
          [ids[who], who, who === 'admin', []],
        )
        await pool.query(
          "INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,now()+interval '1 hour')",
          [digest(sessions[who]), ids[who]],
        )
      }
      const host = randomUUID(),
        store = randomUUID()
      await pool.query(
        "INSERT INTO projects(slug,name) VALUES('shop','Shop'),('mine','Mine')",
      )
      await pool.query(
        "INSERT INTO services(project_slug,slug,name,type) VALUES('shop','web','Web','application'),('shop','worker','Worker','application')",
      )
      await pool.query(
        "INSERT INTO connectors(id,name,token,docker_seen,capabilities,metrics) VALUES($1,'cloud',$2,now(),ARRAY['ended-v1','clickhouse-settings-v1'],'{\"disk_total\":1000}')",
        [host, digest(worker)],
      )
      await pool.query(
        "INSERT INTO database_resources(id,project,connector_id,slug,name,version,engine,encrypted_credentials) VALUES($1,'shop',$2,'events','Events','26','clickhouse','x')",
        [store, host],
      )
      for (const who of ['reader', 'other'] as const)
        await pool.query(
          "INSERT INTO memberships(user_id,project_slug,role) VALUES($1,'shop','member')",
          [ids[who]],
        )
      for (const capability of ['read'])
        await pool.query(
          "INSERT INTO service_grants(user_id,project_slug,capability,service) VALUES($1,'shop',$2,'web')",
          [ids.reader, capability],
        )
      await pool.query(
        "INSERT INTO container_grants(id,user_id,project_slug,capability,kind,connector_id,target) VALUES(gen_random_uuid(),$1,'shop','logs','name',$2,'web-1')",
        [ids.reader, host],
      )
      const now = Date.now()
      const at = (minutes: number) =>
        new Date(now - minutes * 60000).toISOString()
      const end = (more: object) => ({
        container: 'a'.repeat(64),
        name: 'web-1',
        image: 'web:1',
        project: 'shop',
        application: 'web',
        started: at(300),
        finished: at(200),
        exit_code: 1,
        out_of_memory: false,
        asked: false,
        error: null,
        output: 'password=hunter2\n',
        ...more,
      })
      // Kept logs
      assert.equal((await report(end({}), token())).status, 401)
      assert.deepEqual((await report(end({}))).body, { kept: true })
      // The same one again, as after a restart of the connector.
      await report(end({ asked: null }))
      // A crash loop is one entry with the newest log.
      await report(
        end({ started: at(199), finished: at(196), output: 'second' }),
      )
      assert.deepEqual((await report(end({ project: 'elsewhere' }))).body, {
        kept: false,
      })
      const listed = await call('reader', '/projects/shop/ended?service=web')
      assert.equal(listed.status, 200)
      assert.equal(listed.body.watching, true)
      assert.equal(listed.body.ends.length, 1)
      assert.equal(listed.body.ends[0].times, 2)
      assert.equal(listed.body.ends[0].removed, true)
      assert.ok(!JSON.stringify(listed.body).includes('hunter2'))
      const one = `/projects/shop/ended/${listed.body.ends[0].id}`
      assert.equal((await call('reader', one)).body.output, 'second')
      // Someone in the project without the right to read logs.
      assert.deepEqual(
        (await call('other', '/projects/shop/ended?service=web')).body.ends,
        [],
      )
      assert.equal((await call('other', one)).status, 404)
      assert.equal(
        (await call('admin', one.replace('shop', 'mine'))).status,
        404,
      )
      assert.ok(
        !(
          await pool.query('SELECT encrypted_output FROM container_ends')
        ).rows[0].encrypted_output.includes('second'),
      )
      for (let i = 0; i < 25; i++)
        await report(
          end({
            container: i.toString(16).padStart(64, '0'),
            started: at(191 - i),
            finished: at(190 - i),
            name: 'web-2',
          }),
        )
      assert.equal(
        (await call('admin', '/projects/shop/ended?service=web')).body.ends
          .length,
        20,
      )
      // A large log fits.
      assert.equal(
        (
          await report(
            end({
              container: 'b'.repeat(64),
              finished: at(1),
              output: 'é'.repeat(65536),
            }),
          )
        ).status,
        200,
      )
      await report(
        end({
          container: 'c'.repeat(64),
          name: `kloud-clickhouse-${store}`,
          application: 'database-events',
          out_of_memory: true,
        }),
      )
      const databases = `/projects/shop/ended?database=${store}`
      assert.equal((await call('admin', databases)).body.ends.length, 1)
      assert.equal((await call('reader', databases)).status, 403)

      // Memory and volumes
      const inventory = (id: string, data: object) =>
        pool.query(
          'INSERT INTO inventory(connector_id,container_id,data) VALUES($1,$2,$3)',
          [
            host,
            id.repeat(64),
            {
              state: 'running',
              cpu: 1,
              memory: 500,
              memoryLimit: null,
              ...data,
            },
          ],
        )
      await inventory('d', {
        name: 'web-3',
        project: 'shop',
        application: 'web',
        volumes: ['files', 'small'],
      })
      await inventory('e', {
        name: `kloud-clickhouse-${store}`,
        project: 'shop',
        application: 'database-events',
        volumes: ['events'],
      })
      await pool.query(
        'UPDATE connectors SET volumes=$2,volumes_measured=now() WHERE id=$1',
        [
          host,
          JSON.stringify([
            { name: 'files', size: 210 },
            { name: 'small', size: 200 },
            { name: 'events', size: 10 },
            { name: 'left', size: 400 },
          ]),
        ],
      )
      const find = async (who: Who, slug: string) =>
        (await call(who, '/apps')).body.apps.find(
          (item: any) => item.slug === slug,
        )
      let web = await find('admin', 'web')
      assert.equal(web.memory_warning, null)
      assert.deepEqual(
        web.volumes.map((item: any) => [item.name, item.share, item.over]),
        [
          ['files', 21, true],
          ['small', 20, false],
        ],
      )
      assert.equal((await find('admin', 'events')).memory, 500)
      const limit = '/projects/shop/services/web/memory-warning'
      assert.equal(
        (await call('reader', limit, 'PUT', { bytes: 5 * 2 ** 30 })).status,
        403,
      )
      assert.equal(
        (await call('admin', limit, 'PUT', { bytes: 5 * 2 ** 30 })).status,
        200,
      )
      web = await find('admin', 'web')
      assert.equal(web.memory_warning, 5 * 2 ** 30)
      await call('admin', limit, 'PUT', { bytes: null })
      assert.equal((await find('admin', 'web')).memory_warning, null)

      const volumes = `/connectors/${host}/volumes`
      assert.equal((await call('reader', volumes)).status, 403)
      const all = (await call('admin', volumes)).body
      assert.deepEqual(
        all.volumes.map((item: any) => [
          item.name,
          item.used_by.map((user: any) => user.name),
        ]),
        [
          ['left', []],
          ['files', ['Web']],
          ['small', ['Web']],
          ['events', ['Events']],
        ],
      )
      const warnings = async () =>
        (await call('admin', '/attention')).body
          .map((item: any) => item.title)
          .filter((title: string) => title.includes('storage'))
          .sort()
      assert.deepEqual(await warnings(), [
        'A volume uses a lot of storage on cloud',
        'Web uses a lot of storage',
      ])
      assert.equal(
        (await call('reader', volumes, 'PUT', { percent: 50 })).status,
        403,
      )
      assert.equal(
        (await call('admin', volumes, 'PUT', { percent: 50 })).status,
        200,
      )
      assert.deepEqual(await warnings(), [])

      // ClickHouse
      const settings = `/projects/shop/databases/${store}/settings`
      assert.equal((await call('reader', settings)).status, 403)
      const before = (await call('admin', settings)).body
      assert.equal(before.ready, true)
      const wanted = {
        ...before.settings,
        queries: 'off',
        server: 7,
        custom: 'secret_key: abc',
      }
      assert.equal(
        (await call('admin', settings, 'PUT', { ...wanted, server: 0 })).status,
        400,
      )
      assert.equal((await call('admin', settings, 'PUT', wanted)).status, 202)
      assert.equal((await call('admin', settings, 'PUT', wanted)).status, 409)
      const job = (
        await pool.query(
          "SELECT id,config FROM database_jobs WHERE kind='configure'",
        )
      ).rows[0]
      assert.ok(!JSON.stringify(job.config).includes('abc'))
      // Not kept before it worked.
      assert.equal(
        (await call('admin', settings)).body.settings.queries,
        'default',
      )
    } finally {
      await pool.end()
      await db.query(`DROP SCHEMA ${schema} CASCADE`)
      await db.end()
    }
  },
)
