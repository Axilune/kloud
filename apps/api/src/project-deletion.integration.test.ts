import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import pg from 'pg'

test(
  'a project goes with everything in it, and only for those it belongs to',
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL })
    const schema = `deletion_${randomUUID().replaceAll('-', '')}`
    await db.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', `-c search_path=${schema}`)
    process.env.DATABASE_URL = url.href
    process.env.PLATFORM_ENCRYPTION_KEY = 'a'.repeat(64)
    const { pool } = await import('./db.js'),
      { migrate } = await import('./migrate.js'),
      { app } = await import('./app.js'),
      { registerRpc, acceptRpc } = await import('./connector-rpc.js'),
      { token, digest, publicOrigin } = await import('./security.js')
    const sessions: Record<string, string> = {},
      ids: Record<string, string> = {}
    const request = async (
      who: string,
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
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const text = await response.text()
      return { status: response.status, text, body: JSON.parse(text) as any }
    }
    try {
      await migrate()
      for (const who of ['owner', 'friend', 'stranger', 'helper']) {
        ids[who] = randomUUID()
        sessions[who] = token()
        await pool.query(
          'INSERT INTO users(id,username,admin) VALUES($1,$2,$3)',
          [ids[who], who, who === 'owner'],
        )
        await pool.query(
          "INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,now()+interval '1 hour')",
          [digest(sessions[who]!), ids[who]],
        )
      }
      const space = randomUUID(),
        other = randomUUID()
      for (const [id, who] of [
        [space, 'friend'],
        [other, 'stranger'],
      ] as const) {
        await pool.query(
          "INSERT INTO spaces(id,name,limits) VALUES($1,$2,'{}')",
          [id, who],
        )
        await pool.query(
          'INSERT INTO space_members(space,user_id) VALUES($1,$2)',
          [id, ids[who]],
        )
      }
      await pool.query(
        `INSERT INTO projects(slug,name,space) VALUES('shop','Shop',$1),('bare','Bare',$1),('mine','Mine',NULL),('next','Next',NULL)`,
        [space],
      )
      await pool.query(
        `INSERT INTO memberships(user_id,project_slug,role) VALUES($1,'shop','admin'),($1,'bare','admin'),($2,'shop','admin'),($2,'mine','admin')`,
        [ids.friend, ids.helper],
      )

      // The friend runs the space, and nothing outside of it.
      const list = (await request('friend', '/apps')).body.projects
      assert.deepEqual(
        list.map((item: any) => [item.slug, item.owned]),
        [
          ['bare', true],
          ['shop', true],
        ],
      )
      assert.equal(
        (await request('helper', '/apps')).body.projects.some(
          (item: any) => item.owned,
        ),
        false,
      )
      const empty = { apps: [], databases: [] }
      for (const [who, project] of [
        ['friend', 'mine'],
        ['friend', 'not-there'],
        ['stranger', 'bare'],
        ['helper', 'shop'],
        ['helper', 'mine'],
      ] as const)
        for (const [path, method, body] of [
          [`/projects/${project}/deletion`, 'GET', undefined],
          [`/projects/${project}/delete`, 'POST', empty],
          [`/admin/projects/${project}`, 'DELETE', undefined],
          [`/admin/projects/${project}`, 'PUT', { name: 'Taken' }],
        ] as const)
          assert.equal(
            (await request(who, path, method, body)).status,
            403,
            `${who} ${method} ${path}`,
          )
      assert.equal(
        (
          await request('friend', '/admin/projects/bare', 'PUT', {
            name: 'Renamed',
          })
        ).status,
        200,
      )
      assert.equal(
        (await request('friend', '/projects/bare/delete', 'POST', empty))
          .status,
        200,
      )

      const host = randomUUID(),
        away = randomUUID(),
        database = randomUUID(),
        moved = randomUUID(),
        place = randomUUID(),
        revision = randomUUID(),
        run = randomUUID()
      for (const [id, name] of [
        [host, 'Cloud'],
        [away, 'Home'],
      ])
        await pool.query(
          "INSERT INTO connectors(id,name,token,seen,docker_seen,capabilities,volumes) VALUES($1,$2,$1::uuid::text,now(),now(),ARRAY['volumes-v1'],$3)",
          [
            id,
            name,
            JSON.stringify(
              ['web-data', 'web-old', 'shared', 'foreign'].map((item) => ({
                name: item,
                size: 5,
                used: item === 'web-data',
              })),
            ),
          ],
        )
      await pool.query(
        "INSERT INTO services(project_slug,slug,name,type) VALUES('shop','web','Web','application')",
      )
      await pool.query(
        "INSERT INTO service_revisions(id,project,service,connector_id,encrypted_config,source_label) VALUES($1,'shop','web',$2,'x','image')",
        [revision, host],
      )
      await pool.query(
        "INSERT INTO service_runs(id,revision,connector_id,status,started,request_key) VALUES($1,$2,$3,'running',now(),$1)",
        [run, revision, host],
      )
      for (const [id, project, name] of [
        [database, 'shop', 'Data'],
        [moved, 'next', 'Moved'],
      ])
        await pool.query(
          "INSERT INTO database_resources(id,project,slug,name,connector_id,version,encrypted_credentials) VALUES($1,$2,'data',$3,$4,'17.6','x')",
          [id, project, name, host],
        )
      await pool.query(
        "INSERT INTO backup_destinations(id,project,connector_id,name,kind,encrypted_config,built_in) VALUES($1,'shop',$2,'This server','disk','x',true)",
        [place, host],
      )
      for (const resource of [database, moved]) {
        const job = randomUUID()
        await pool.query(
          "INSERT INTO database_jobs(id,resource,connector_id,kind,request_key,state) VALUES($1,$2,$3,'backup',$1,'succeeded')",
          [job, resource, host],
        )
        await pool.query(
          "INSERT INTO database_archives(id,job,resource,destination,state,metadata) VALUES($1,$1,$2,$3,'complete','{}')",
          [job, resource, place],
        )
      }
      await pool.query(
        'INSERT INTO inventory(connector_id,container_id,data) VALUES($1,$2,$3),($1,$4,$5)',
        [
          host,
          'a'.repeat(64),
          {
            name: 'kloud-shop-web',
            state: 'running',
            project: 'shop',
            application: 'web',
            volumes: ['web-data', 'foreign'],
          },
          'b'.repeat(64),
          { name: 'someone', state: 'running', volumes: ['foreign'] },
        ],
      )
      await pool.query(
        "INSERT INTO volume_history(connector_id,name,project,app,app_name,shared) VALUES($1,'web-data','shop','web','Web',false),($1,'web-old','shop','web','Web',false),($1,'shared','shop','web','Web',true)",
        [host],
      )
      const look = () => request('friend', '/projects/shop/deletion')
      let plan = (await look()).body
      assert.deepEqual(
        plan.volumes.map((item: any) => item.name),
        ['web-data', 'web-old'],
      )
      assert.equal(plan.databases[0].backups, 1)
      assert.match(plan.problems.join(), /Web is being deployed/)
      assert.match(plan.problems.join(), /Update the connector on Cloud/)
      const everything = {
        apps: ['web'],
        databases: [database],
        volumes: [{ server: host, name: 'web-data' }],
      }
      const attempt = (body: unknown = everything) =>
        request('friend', '/projects/shop/delete', 'POST', body)
      assert.equal((await attempt()).status, 409)
      await pool.query(
        "UPDATE service_runs SET status='succeeded',started=now()-interval '1 minute'",
      )
      await pool.query(
        "UPDATE connectors SET capabilities=ARRAY['volumes-v1','remove-database-v1'],seen=now()-interval '1 minute' WHERE id=$1",
        [host],
      )
      assert.match((await attempt()).text, /Cloud is offline/)
      await pool.query('UPDATE connectors SET seen=now()')

      const asked: any[] = []
      let fail = true
      const socket = Object.assign(new EventEmitter(), {
        readyState: 1,
        send(text: string) {
          const { id, operation } = JSON.parse(text)
          asked.push(operation)
          const broken = fail && operation.action === 'remove-database'
          setImmediate(() =>
            acceptRpc(
              host,
              broken
                ? { id, error: 'Docker said no' }
                : { id, result: { removed: 1, deleted: true } },
            ),
          )
        },
      })
      registerRpc(host, socket as any)
      // Nothing that was not in the list goes along.
      for (const body of [
        { ...everything, apps: [] },
        { ...everything, databases: [] },
        { ...everything, volumes: [{ server: host, name: 'foreign' }] },
        { ...everything, volumes: [{ server: host, name: 'shared' }] },
      ])
        assert.equal((await attempt(body)).status, 409)
      assert.deepEqual(asked, [])
      assert.match((await attempt()).text, /still there.*Docker said no/)
      assert.ok(!asked.some((item) => item.action === 'remove-volume'))
      assert.equal(
        (await pool.query("SELECT 1 FROM services WHERE project_slug='shop'"))
          .rowCount,
        1,
      )
      fail = false
      asked.length = 0
      const done = await attempt()
      assert.equal(done.status, 200, done.text)
      assert.deepEqual(done.body.left, [])
      assert.deepEqual(
        asked.map((item) => [
          item.action,
          item.application ?? item.resource ?? item.name,
        ]),
        [
          ['remove-app', 'web'],
          ['remove-database', database],
          ['remove-volume', 'web-data'],
        ],
      )
      for (const [table, column] of [
        ['projects', 'slug'],
        ['services', 'project_slug'],
        ['database_resources', 'project'],
        ['backup_destinations', 'project'],
      ])
        assert.equal(
          (await pool.query(`SELECT 1 FROM ${table} WHERE ${column}='shop'`))
            .rowCount,
          0,
          table,
        )
      // The backup of a database that moved away is still there.
      assert.deepEqual(
        (
          await pool.query(
            'SELECT d.project,a.resource FROM database_archives a JOIN backup_destinations d ON d.id=a.destination',
          )
        ).rows,
        [{ project: 'next', resource: moved }],
      )
      assert.deepEqual(
        (await pool.query('SELECT name,deleted_by FROM volume_deletions')).rows,
        [{ name: 'web-data', deleted_by: 'friend' }],
      )
      assert.equal((await look()).status, 403)
    } finally {
      await pool.end()
      await db.query(`DROP SCHEMA ${schema} CASCADE`)
      await db.end()
    }
  },
)
