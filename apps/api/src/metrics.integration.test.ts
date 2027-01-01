import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'

test(
  'metrics: one write a minute, averages, and only what a person may see',
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const adminDb = new pg.Pool({
      connectionString: process.env.TEST_DATABASE_URL,
    })
    const schema = `metrics_${randomUUID().replaceAll('-', '')}`
    await adminDb.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', `-c search_path=${schema}`)
    process.env.DATABASE_URL = url.href
    process.env.PLATFORM_ENCRYPTION_KEY = 'ef'.repeat(32)
    const { pool } = await import('./db.js'),
      { migrate } = await import('./migrate.js'),
      { app } = await import('./app.js'),
      { token, digest, publicOrigin } = await import('./security.js'),
      { recordMetrics } = await import('./metrics.js')
    const sessions = { danny: token(), friend: token() }
    const people = { danny: randomUUID(), friend: randomUUID() }
    const host = randomUUID(),
      space = randomUUID(),
      database = randomUUID()
    const get = async (who: 'danny' | 'friend', query = '') => {
      const response = await app.request(`/metrics?range=hour${query}`, {
        headers: {
          origin: publicOrigin,
          cookie: `session=${sessions[who]}`,
        },
      })
      assert.equal(response.status, 200, await response.clone().text())
      return (await response.json()) as any
    }
    const container = (
      letter: string,
      name: string,
      project: string | null,
      memory: number,
    ) => ({
      id: letter.repeat(64),
      name,
      state: 'running' as const,
      project,
      application: project && 'web',
      cpu: 10,
      memory,
      memoryLimit: null,
      rx: 100,
      tx: 50,
      disk: 7,
    })
    const containers = [
      container('a', 'secret-shop', 'shop', 1000),
      container('b', 'wiki', 'wiki', 200),
      container('c', `kloud-mongodb-${database}`, null, 300),
      container('d', 'jellyfin', null, 400),
    ]
    const snapshot = (memory: number) => ({
      version: 1 as const,
      type: 'snapshot' as const,
      host: 'h',
      containers,
      server: {
        cpu: memory / 100,
        cores: 4,
        memory,
        memory_total: 9000,
        disk: 5,
        disk_total: 10,
      },
    })
    try {
      await migrate()
      for (const who of ['danny', 'friend'] as const) {
        await pool.query(
          'INSERT INTO users(id,username,admin) VALUES($1,$2,$3)',
          [people[who], who, who === 'danny'],
        )
        await pool.query(
          "INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,now()+interval '1 hour')",
          [digest(sessions[who]), people[who]],
        )
      }
      await pool.query(
        "INSERT INTO connectors(id,name,token,docker_seen,metrics) VALUES($1,'Cloud','x',now(),$2)",
        [host, snapshot(4000).server],
      )
      await pool.query(
        `INSERT INTO spaces(id,name,limits) VALUES($1,'Friend','{"memory_mb":512,"cpus":1}')`,
        [space],
      )
      await pool.query(
        "INSERT INTO projects(slug,name,space) VALUES('shop','Shop',NULL),('wiki','Wiki',$1)",
        [space],
      )
      await pool.query(
        "INSERT INTO services(project_slug,slug,name,type) VALUES('shop','web','Shop','application'),('wiki','web','Wiki','application')",
      )
      await pool.query(
        "INSERT INTO memberships(user_id,project_slug,role) VALUES($1,'wiki','admin')",
        [people.friend],
      )
      await pool.query(
        "INSERT INTO database_resources(id,project,slug,name,connector_id,version,encrypted_credentials,engine,state) VALUES($1,'shop','data','Orders',$2,'8','x','mongodb','ready')",
        [database, host],
      )
      for (const item of containers)
        await pool.query(
          'INSERT INTO inventory(connector_id,container_id,data) VALUES($1,$2,$3)',
          [host, item.id, item],
        )
      const start = Math.floor(Date.now() / 60000) * 60000 - 5 * 60000
      for (const [seconds, memory] of [
        [0, 1000],
        [10, 3000],
        [50, 5000],
        [60, 100],
      ] as const)
        await recordMetrics(
          pool,
          host,
          snapshot(memory),
          start + seconds * 1000,
        )
      const rows = (
        await pool.query('SELECT scope,cpu,memory FROM metrics ORDER BY scope')
      ).rows
      assert.deepEqual(
        rows.map((row) => [row.scope, row.cpu, Number(row.memory)]),
        [
          ['', 30, 3000],
          ['app:shop/web', 10, 1000],
          ['app:wiki/web', 10, 200],
          [`database:${database}`, 10, 300],
          ['other:jellyfin', 10, 400],
        ],
      )
      const all = await get('danny')
      assert.equal(all.servers[0].now.memory, 4000)
      assert.equal(all.servers[0].now.rx, 400)
      assert.equal(all.history.length, 1)
      assert.equal(all.history[0].memory, 3000)
      assert.deepEqual(
        all.apps.map((item: any) => [item.name, item.app?.type ?? null]),
        [
          ['Shop', 'service'],
          ['jellyfin', null],
          ['Orders', 'database'],
          ['Wiki', 'service'],
        ],
      )
      // A friend sees their own space, and nothing that hints at the rest.
      for (const query of [`&space=${space}`, '', `&space=${randomUUID()}`]) {
        const mine = await get('friend', query)
        assert.equal(mine.servers, null)
        assert.doesNotMatch(
          JSON.stringify(mine),
          /shop|jellyfin|orders|9000|4000|1000/i,
        )
        const seen = query === `&space=${space}`
        assert.equal(mine.apps.length, seen ? 1 : 0)
        assert.deepEqual(
          mine.history.map((row: any) => row.memory),
          seen ? [200] : [],
        )
      }
      // Danny looking at that space sees only that space too.
      const other = await get('danny', `&space=${space}`)
      assert.equal(other.servers, null)
      assert.deepEqual(
        other.apps.map((item: any) => item.name),
        ['Wiki'],
      )

      // Finished quarters become one row each.
      await recordMetrics(pool, host, snapshot(100), start + 16 * 60000)
      await recordMetrics(pool, host, snapshot(100), start + 32 * 60000)
      const quarters = (
        await pool.query(
          "SELECT count(*)::int AS n,max(memory)::int AS memory FROM metrics WHERE quarter AND scope=''",
        )
      ).rows[0]
      assert.ok(quarters.n >= 2)
      assert.ok(quarters.memory > 100)
    } finally {
      await pool.end()
      await adminDb.query(`DROP SCHEMA ${schema} CASCADE`)
      await adminDb.end()
    }
  },
)
