import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import pg from 'pg'

test(
  'every type of database, chosen tables, download, upload and restore in place',
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const adminDb = new pg.Pool({
      connectionString: process.env.TEST_DATABASE_URL,
    })
    const schema = `files_${randomUUID().replaceAll('-', '')}`
    await adminDb.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', `-c search_path=${schema}`)
    process.env.DATABASE_URL = url.href
    process.env.PLATFORM_ENCRYPTION_KEY = 'ef'.repeat(32)
    const { pool } = await import('./db.js'),
      { migrate } = await import('./migrate.js'),
      { app } = await import('./app.js'),
      { token, digest, publicOrigin } = await import('./security.js')
    const people = { admin: randomUUID(), member: randomUUID() }
    const sessions = { admin: token(), member: token() }
    const hosts = { now: randomUUID(), old: randomUUID() }
    const credential = token()
    const base = '/projects/demo/databases'
    const request = (
      path: string,
      method = 'GET',
      body?: unknown,
      who: 'admin' | 'member' = 'admin',
    ) =>
      app.request(base + path, {
        method,
        headers: {
          origin: publicOrigin,
          cookie: `session=${sessions[who]}`,
          'content-type': 'application/json',
        },
        body:
          body === undefined
            ? undefined
            : body instanceof Uint8Array
              ? (body as Uint8Array<ArrayBuffer>)
              : JSON.stringify(body),
      })
    const ok = async (
      path: string,
      method = 'GET',
      body?: unknown,
      who: 'admin' | 'member' = 'admin',
    ) => {
      const response = await request(path, method, body, who)
      assert.ok(response.ok, `${path}: ${await response.clone().text()}`)
      return (await response.json()) as any
    }
    const refused = async (
      status: number,
      pattern: RegExp,
      ...args: Parameters<typeof request>
    ) => {
      const response = await request(...args)
      const text = await response.text()
      assert.equal(response.status, status, text)
      assert.match(text, pattern)
    }
    const machine = (path: string, body?: unknown) =>
      app.request('/connectors/recovery/' + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { authorization: `Bearer ${credential}` },
        body:
          body === undefined
            ? undefined
            : body instanceof Uint8Array
              ? (body as Uint8Array<ArrayBuffer>)
              : JSON.stringify(body),
      })
    const claim = async () =>
      ((await (await machine('claim', {})).json()) as any).job
    const finish = async (job: any, result: object = {}, more: object = {}) => {
      const response = await machine(`${job.id}/result`, {
        state: 'succeeded',
        log: '',
        result,
        ...more,
      })
      assert.equal(response.status, 200, await response.text())
    }
    try {
      await migrate()
      await migrate()
      await pool.query(
        "INSERT INTO users(id,username,admin) VALUES($1,'admin',true),($2,'member',false)",
        [people.admin, people.member],
      )
      await pool.query(
        "INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,now()+interval '1 hour'),($3,$4,now()+interval '1 hour')",
        [
          digest(sessions.admin),
          people.admin,
          digest(sessions.member),
          people.member,
        ],
      )
      await pool.query("INSERT INTO projects(slug,name) VALUES('demo','Demo')")
      await pool.query(
        "INSERT INTO memberships(user_id,project_slug,role) VALUES($1,'demo','member')",
        [people.member],
      )
      await pool.query(
        "INSERT INTO connectors(id,name,token,capabilities) VALUES($1,'Now',$2,ARRAY['postgres','database-public-v1','databases-v1']),($3,'Old','x',ARRAY['postgres'])",
        [hosts.now, digest(credential), hosts.old],
      )
      const create = async (engine: string, slug = engine) => {
        const made = await ok('', 'POST', {
          slug,
          name: slug,
          engine,
          connector_id: hosts.now,
          request_key: randomUUID(),
        })
        const job = await claim()
        assert.equal(job.engine, engine)
        await finish(job)
        return made.resource as string
      }
      await refused(409, /Update the connector.*MongoDB/, '', 'POST', {
        slug: 'x',
        name: 'x',
        engine: 'mongodb',
        connector_id: hosts.old,
        request_key: randomUUID(),
      })
      const mongo = await create('mongodb'),
        copy = await create('mongodb', 'copy'),
        redis = await create('redis'),
        valkey = await create('valkey')
      const secret = await ok(`/${mongo}/credentials`)
      assert.equal(secret.hostname, `kloud-mongodb-${mongo}`)
      assert.equal(secret.port, 27017)
      assert.equal(secret.engine, 'mongodb')
      assert.match(secret.password, /^[\w-]{43}$/)
      const cache = await ok(`/${redis}/credentials`)
      assert.equal(cache.username, 'default')
      assert.match(cache.password, /^[\w-]{43}$/)
      // Opens on the port that programs for this type expect.
      assert.equal((await ok(`/${mongo}/public`, 'PUT', {})).public.port, 27017)
      assert.match(
        (await ok(`/${redis}/public`, 'PUT', {})).public.note,
        /password itself without encryption/,
      )

      // The list of collections comes from the server.
      await ok(`/${mongo}/tables`, 'POST')
      const list = await claim()
      assert.equal(list.kind, 'tables')
      await finish(list, { items: [{ name: 'users', bytes: 10 }] })
      assert.deepEqual((await ok(`/${mongo}`)).items, [
        { name: 'users', bytes: 10 },
      ])
      await refused(
        403,
        /backup permission/,
        `/${mongo}/tables`,
        'POST',
        undefined,
        'member',
      )

      // A daily backup of one collection, in the folder of the server.
      await refused(400, /as a whole/, `/${redis}/policies`, 'POST', {
        name: 'Daily',
        cron: '0 2 * * *',
        timezone: 'UTC',
        tables: ['x'],
        destinations: [{ destination: 'server', keep: 7 }],
      })
      // Keys of a storage can be seen and changed later, but lists hide them.
      const storage = {
        kind: 's3',
        endpoint: 'https://s3.example.test',
        region: 'us-east-1',
        bucket: 'backups',
        prefix: 'kloud',
        accessKey: 'access',
        secretKey: 'storage-secret',
      }
      const place = await ok('/destinations', 'POST', {
        name: 'Storage',
        connector_id: hosts.now,
        config: storage,
      })
      await ok(`/destinations/${place.id}`, 'PUT', {
        name: 'Storage',
        config: { ...storage, secretKey: 'storage-secret-2' },
      })
      assert.equal(
        (await ok(`/destinations/${place.id}`)).config.secretKey,
        'storage-secret-2',
      )
      assert.ok(
        !JSON.stringify(await ok('/destinations/list')).includes(
          'storage-secret',
        ),
      )
      const policy = await ok(`/${mongo}/policies`, 'POST', {
        name: 'Daily',
        cron: '0 2 * * *',
        timezone: 'UTC',
        enabled: true,
        tables: ['users'],
        destinations: [{ destination: 'server', keep: 7 }],
      })
      await pool.query(
        "UPDATE backup_policies SET next_run=now()-interval '1 minute' WHERE id=$1",
        [policy.id],
      )
      const planned = await claim()
      assert.equal(planned.kind, 'backup')
      assert.deepEqual(planned.backup.tables, ['users'])
      assert.equal(planned.backup.destinations[0].keep, 7)
      assert.deepEqual(planned.backup.destinations[0].config, {
        kind: 'disk',
        root: '',
      })
      const content = randomBytes(9 * 1024 * 1024)
      const checksum = createHash('sha256').update(content).digest('hex')
      const metadata = {
        kind: 'disk',
        size: content.length,
        checksum,
        engine: 'mongodb',
        sourceVersion: '8.0.40',
        policy: policy.id,
        job: planned.id,
      }
      await finish(
        planned,
        {},
        {
          artifacts: [
            {
              destination: planned.backup.destinations[0].destination,
              state: 'complete',
              metadata,
            },
          ],
        },
      )
      const archive = (await ok(`/${mongo}`)).archives[0]
      assert.equal(archive.destination_name, 'This server')

      // Download it, in parts, as the person who asked for it only.
      const download = await ok(
        `/${mongo}/archives/${archive.id}/download`,
        'POST',
      )
      const exporting = await claim()
      assert.equal(exporting.kind, 'export')
      assert.equal(exporting.archive.checksum, checksum)
      const half = 8 * 1024 * 1024
      assert.equal(
        (await machine(`${exporting.id}/parts/0`, content.subarray(0, half)))
          .status,
        200,
      )
      assert.equal(
        (await ok(`/${mongo}/downloads/${download.id}`)).ready,
        false,
      )
      assert.equal(
        (await machine(`${exporting.id}/parts/1`, content.subarray(half)))
          .status,
        200,
      )
      await finish(exporting)
      const file = await request(`/${mongo}/downloads/${download.id}/file`)
      assert.match(
        file.headers.get('content-disposition')!,
        /^attachment; filename="mongodb-[\d-]+\.archive\.gz"$/,
      )
      assert.ok(Buffer.from(await file.arrayBuffer()).equals(content))
      assert.equal(
        (
          await request(
            `/${mongo}/downloads/${download.id}/file`,
            'GET',
            undefined,
            'member',
          )
        ).status,
        403,
      )

      // Upload it into the other database, and look before anything changes.
      const upload = await ok(`/${copy}/uploads`, 'POST', {
        name: 'mine.gz',
        size: content.length,
      })
      await refused(413, /2 GB/, `/${copy}/uploads`, 'POST', {
        name: 'big',
        size: 3 * 1024 ** 3,
      })
      const parts = `/${copy}/uploads/${upload.id}/parts`
      await ok(`${parts}/0`, 'PUT', content.subarray(0, half))
      await refused(
        400,
        /does not belong/,
        `${parts}/1`,
        'PUT',
        content.subarray(0, 5),
      )
      await refused(
        409,
        /missing/,
        `/${copy}/uploads/${upload.id}/complete`,
        'POST',
      )
      await ok(`${parts}/1`, 'PUT', content.subarray(half))
      await refused(404, /Upload the file again/, `/${copy}/replace`, 'POST', {
        transfer: upload.id,
        all: true,
        confirm: true,
        request_key: randomUUID(),
      })
      await ok(`/${copy}/uploads/${upload.id}/complete`, 'POST')
      await refused(
        403,
        /restore permission/,
        `/${copy}/inspections`,
        'POST',
        { transfer: upload.id },
        'member',
      )
      const look = await ok(`/${copy}/inspections`, 'POST', {
        transfer: upload.id,
      })
      const looking = await claim()
      assert.deepEqual(looking.transfer, { checksum, parts: 2 })
      const second = await machine(`${looking.id}/parts/1`)
      assert.ok(
        Buffer.from(await second.arrayBuffer()).equals(content.subarray(half)),
      )
      await finish(looking, { source: { items: ['users'] }, current: [] })
      assert.deepEqual(
        (await ok(`/${copy}/inspections/${look.id}`)).result.source.items,
        ['users'],
      )
      // Another database must not read a file that was not meant for it.
      await refused(404, /again/, `/${mongo}/inspections`, 'POST', {
        transfer: upload.id,
      })
      await refused(400, /./, `/${copy}/replace`, 'POST', {
        transfer: upload.id,
        all: true,
        confirm: false,
        request_key: randomUUID(),
      })
      await ok(`/${copy}/replace`, 'POST', {
        transfer: upload.id,
        all: true,
        confirm: true,
        request_key: randomUUID(),
      })
      const replacing = await claim()
      assert.equal(replacing.all, true)
      assert.equal(replacing.backup.id, copy)
      assert.equal(replacing.backup.destinations[0].keep, 3)
      await finish(
        replacing,
        {},
        {
          artifacts: [
            {
              destination: replacing.backup.destinations[0].destination,
              state: 'complete',
              metadata: {
                ...metadata,
                policy: copy,
                job: replacing.id,
                before_restore: true,
              },
            },
          ],
        },
      )
      assert.equal(
        (await ok(`/${copy}`)).archives[0].metadata.before_restore,
        true,
      )

      // A restore point also goes straight into another database of the type.
      await ok(`/${copy}/inspections`, 'POST', { archive: archive.id })
      const direct = await claim()
      assert.equal(direct.archive.job, planned.id)
      await finish(direct)
      await refused(
        409,
        /MongoDB backup, and this database is Redis/,
        `/${redis}/inspections`,
        'POST',
        { archive: archive.id },
      )

      // Files of Redis 8 are too new for Valkey, the other way round works.
      await ok(`/${redis}/backups`, 'POST', { request_key: randomUUID() })
      const whole = await claim()
      assert.equal(whole.backup.id, redis)
      assert.equal(whole.backup.tables, null)
      await finish(
        whole,
        {},
        {
          artifacts: [
            {
              destination: whole.backup.destinations[0].destination,
              state: 'complete',
              metadata: {
                ...metadata,
                engine: 'redis',
                sourceVersion: '8.12.2',
                rdb: 17,
                native: false,
                policy: redis,
                job: whole.id,
              },
            },
          ],
        },
      )
      const newer = (await ok(`/${redis}`)).archives[0]
      await refused(
        409,
        /too new for Valkey/,
        `/${valkey}/inspections`,
        'POST',
        { archive: newer.id },
      )

      // Removing a schedule keeps its backups; each can be deleted itself.
      await ok(`/${mongo}/policies/${policy.id}`, 'DELETE')
      assert.equal((await ok(`/${mongo}`)).archives.length, 1)
      await ok(`/${mongo}/archives/${archive.id}`, 'DELETE')
      const deleting = await claim()
      assert.equal(deleting.kind, 'delete-archive')
      await finish(deleting)
      assert.equal((await ok(`/${mongo}`)).archives[0].state, 'pruned')

      // A lost reader does not stop the other databases of the server.
      await ok(`/${mongo}/tables`, 'POST')
      const lost = await claim()
      await pool.query(
        "UPDATE database_jobs SET started=now()-interval '2 hours' WHERE id=$1",
        [lost.id],
      )
      await ok(`/${redis}/operations`, 'POST', {
        action: 'restart',
        request_key: randomUUID(),
      })
      assert.equal((await claim()).kind, 'restart')
    } finally {
      await pool.end()
      await adminDb.query(`DROP SCHEMA ${schema} CASCADE`)
      await adminDb.end()
    }
  },
)
