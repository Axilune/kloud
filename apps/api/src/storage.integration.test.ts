import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'

test(
  'volumes are shown to their owners, and only unused ones can be deleted',
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL })
    const schema = `storage_${randomUUID().replaceAll('-', '')}`
    await db.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', `-c search_path=${schema}`)
    process.env.DATABASE_URL = url.href
    process.env.PLATFORM_ENCRYPTION_KEY = 'a'.repeat(64)
    const { pool } = await import('./db.js'),
      { migrate } = await import('./migrate.js'),
      { readStorage, rememberVolumes } = await import('./storage.js')
    try {
      await migrate()
      const host = randomUUID()
      const person = async (name: string, capabilities: string[] = []) => {
        const row = (
          await pool.query(
            'INSERT INTO users(id,username,admin,capabilities) VALUES($1,$2,$3,$4) RETURNING *',
            [randomUUID(), name, name === 'admin', capabilities],
          )
        ).rows[0]
        return row
      }
      const admin = await person('admin'),
        owner = await person('owner'),
        member = await person('member'),
        cleaner = await person('cleaner', [
          'inventory.manage',
          'volumes.delete',
        ]),
        reader = await person('reader', ['inventory.manage'])
      await pool.query(
        "INSERT INTO projects(slug,name) VALUES('shop','Shop'),('other','Other')",
      )
      await pool.query(
        "INSERT INTO services(project_slug,slug,name,type) VALUES('shop','web','Web','application'),('other','api','Api','application')",
      )
      await pool.query(
        "INSERT INTO memberships(user_id,project_slug,role) VALUES($1,'shop','admin'),($2,'shop','member')",
        [owner.id, member.id],
      )
      const sizes = [
        'shop-data',
        'shared',
        'other-data',
        'nobody',
        'hidden',
      ].map((name) => ({ name, size: 100, used: name === 'hidden' }))
      await pool.query(
        "INSERT INTO connectors(id,name,token,seen,docker_seen,capabilities,metrics,volumes) VALUES($1,'cloud','x',now(),now(),ARRAY['volumes-v1'],'{\"disk\":500,\"disk_total\":1000}',$2)",
        [
          host,
          JSON.stringify([
            ...sizes,
            { name: 'kloud_secrets', size: 1, used: false, kloud: true },
          ]),
        ],
      )
      const container = (id: string, project: string, application: string) =>
        pool.query(
          'INSERT INTO inventory(connector_id,container_id,data) VALUES($1,$2,$3)',
          [
            host,
            id.repeat(64),
            {
              id: id.repeat(64),
              name: application,
              state: 'exited',
              project,
              application,
              volumes: [`${project}-data`, 'shared'],
            },
          ],
        )
      await container('a', 'shop', 'web')
      await container('b', 'other', 'api')
      await rememberVolumes()
      const look = async (user: any) =>
        Object.fromEntries(
          (await readStorage(user)).volumes.map((item) => [item.name, item]),
        )
      // Even a stopped container keeps its volume.
      assert.equal((await look(admin))['shop-data']!.state, 'used')
      assert.equal((await look(admin))['shop-data']!.can_delete, false)
      assert.deepEqual(Object.keys(await look(owner)).sort(), [
        'shared',
        'shop-data',
      ])
      // What the other project has is not mentioned.
      assert.deepEqual(
        (await look(owner)).shared!.used_by.map((item) => item.name),
        ['Web'],
      )

      await pool.query('DELETE FROM inventory')
      const left = await look(owner)
      assert.deepEqual(Object.keys(left), ['shop-data'])
      assert.equal(left['shop-data']!.can_delete, true)
      assert.equal(left['shop-data']!.last!.app, 'Web')
      assert.deepEqual(await look(member), {})
      const all = await look(cleaner)
      assert.equal(all.nobody!.can_delete, true)
      assert.equal(all.hidden!.state, 'hidden')
      assert.equal(all.hidden!.can_delete, false)
      assert.equal(all.kloud_secrets!.can_delete, false)
      const seen = await look(reader)
      assert.equal(seen.nobody!.can_delete, false)

      await pool.query("UPDATE connectors SET seen=now()-interval '1 hour'")
      assert.equal((await look(admin)).nobody!.can_delete, false)
    } finally {
      await pool.end()
      await db.query(`DROP SCHEMA ${schema} CASCADE`)
      await db.end()
    }
  },
)
