import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import pg from 'pg'
import { s3App } from '@kloud/protocol/buckets'

test(
  'buckets and keys follow the permissions of the app',
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL })
    const schema = `s3_${randomUUID().replaceAll('-', '')}`
    await db.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', `-c search_path=${schema}`)
    process.env.DATABASE_URL = url.href
    process.env.PLATFORM_ENCRYPTION_KEY = 'a'.repeat(64)
    const { pool } = await import('./db.js'),
      { migrate } = await import('./migrate.js'),
      { app } = await import('./app.js'),
      { digest, publicOrigin } = await import('./security.js'),
      { seal } = await import('./platform-secrets.js'),
      { acceptRpc, registerRpc } = await import('./connector-rpc.js')
    const host = randomUUID(),
      container = 'c'.repeat(64),
      asked: any[] = []
    let answer: object = { ok: true }
    const socket = Object.assign(new EventEmitter(), {
      readyState: 1,
      terminate() {},
      send(text: string) {
        const { id, operation } = JSON.parse(text)
        asked.push(operation)
        setImmediate(() => acceptRpc(host, { id, result: answer }))
      },
    })
    const ids: Record<string, string> = {}
    const ask = async (
      who: string,
      path: string,
      method = 'GET',
      body?: unknown,
    ) => {
      const response = await app.request(path, {
        method,
        headers: {
          origin: publicOrigin,
          cookie: `session=${who}`,
          'content-type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      return { status: response.status, body: (await response.json()) as any }
    }
    try {
      await migrate()
      const grants: Record<string, string[]> = {
        admin: [],
        deployer: ['read', 'deploy'],
        revealer: ['read', 'deploy', 'reveal'],
        reader: ['read'],
        stranger: [],
      }
      await pool.query(
        "INSERT INTO projects(slug,name) VALUES('shop','Shop'),('other','Other')",
      )
      await pool.query(
        "INSERT INTO services(project_slug,slug,name,type) VALUES('shop','files','Files','application'),('shop','web','Web','application')",
      )
      for (const [name, rights] of Object.entries(grants)) {
        ids[name] = randomUUID()
        await pool.query(
          'INSERT INTO users(id,username,admin) VALUES($1,$2,$3)',
          [ids[name], name, name === 'admin'],
        )
        await pool.query(
          "INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,now()+interval '1 hour')",
          [digest(name), ids[name]],
        )
        await pool.query(
          "INSERT INTO memberships(user_id,project_slug,role) VALUES($1,$2,'member')",
          [ids[name], name === 'stranger' ? 'other' : 'shop'],
        )
        for (const right of rights)
          await pool.query(
            "INSERT INTO service_grants(user_id,project_slug,service,capability) VALUES($1,'shop','files',$2)",
            [ids[name], right],
          )
      }
      await pool.query(
        "INSERT INTO connectors(id,name,token,seen,docker_seen,capabilities) VALUES($1,'cloud','x',now(),now(),ARRAY['deploy','runtime','postgres'])",
        [host],
      )
      registerRpc(host, socket as any)
      const revision = (service: string, config: object) =>
        pool.query(
          "INSERT INTO service_revisions(id,project,service,encrypted_config,source_label,connector_id) VALUES($1,'shop',$2,$3,'x',$4)",
          [randomUUID(), service, seal(config), host],
        )
      const storage = s3App(host, 'files', 'secret-password', 'abc123', false)
      await revision('files', storage)
      await revision('web', {
        ...storage,
        source: { type: 'image', image: 'nginx' },
      })
      await pool.query(
        'INSERT INTO inventory(connector_id,container_id,data) VALUES($1,$2,$3)',
        [
          host,
          container,
          {
            id: container,
            name: 'kloud-shop-files',
            state: 'running',
            project: 'shop',
            application: 'files',
          },
        ],
      )
      const path = '/projects/shop/services/files/s3'
      assert.equal((await ask('admin', path)).status, 409)
      await pool.query(
        "UPDATE connectors SET capabilities=capabilities||'{s3-v1}'",
      )
      assert.equal((await ask('admin', path)).status, 200)
      assert.deepEqual(asked.pop(), {
        kind: 'runtime',
        action: 's3',
        container,
        op: 'overview',
      })
      // An app that is no S3 storage is never asked.
      assert.equal(
        (await ask('admin', '/projects/shop/services/web/s3')).status,
        404,
      )
      assert.equal((await ask('stranger', path)).status >= 400, true)
      assert.equal((await ask('reader', path)).status, 403)
      const key = { name: 'site', buckets: ['photos'], write: true }
      assert.equal(
        (await ask('deployer', `${path}/keys`, 'POST', key)).status,
        403,
      )
      assert.equal(
        (await ask('deployer', `${path}/buckets/photos?files=true`, 'DELETE'))
          .status,
        403,
      )
      assert.equal(asked.length, 0)
      assert.equal(
        (await ask('deployer', `${path}/buckets`, 'POST', { name: 'photos' }))
          .status,
        201,
      )
      answer = { id: 'KEY', secret: 'once' }
      assert.deepEqual(
        (await ask('revealer', `${path}/keys`, 'POST', key)).body,
        answer,
      )
      for (const name of ['../x', 'Photos', 'a b', '-rf'])
        assert.equal(
          (await ask('admin', `${path}/buckets`, 'POST', { name })).status,
          400,
          name,
        )
      answer = { problem: 'The bucket you tried to delete is not empty' }
      const refused = await ask('admin', `${path}/buckets/photos`, 'DELETE')
      assert.equal(refused.status, 409)
      assert.match(refused.body.error, /not empty/)
      assert.equal(asked.pop().files, false)

      // Backups on the same server are pointed out, also by another name.
      await pool.query(
        "INSERT INTO service_domains(id,project,service,connector_id,config) VALUES($1,'shop','files',$2,$3)",
        [
          randomUUID(),
          host,
          {
            hostname: 's3.example.com',
            path: '/',
            port: 9000,
            container: 'kloud-shop-files',
            https: true,
            redirect: true,
          },
        ],
      )
      for (const name of ['s3.example.com', 's3.elsewhere.com'])
        await pool.query(
          "INSERT INTO backup_destinations(id,project,connector_id,name,kind,encrypted_config) VALUES($1,'shop',$2,$3,'s3',$4)",
          [
            randomUUID(),
            host,
            name,
            seal({ kind: 's3', endpoint: `https://${name}` }),
          ],
        )
      const places = await ask(
        'admin',
        '/projects/shop/databases/destinations/list',
      )
      assert.deepEqual(
        places.body.map((item: any) => [item.name, item.same_server]),
        [
          ['s3.elsewhere.com', false],
          ['s3.example.com', true],
        ],
      )
      assert.ok(!JSON.stringify(places.body).includes('encrypted'))
    } finally {
      await pool.end()
      await db.query(`DROP SCHEMA ${schema} CASCADE`)
      await db.end()
    }
  },
)
