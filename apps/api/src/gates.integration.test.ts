import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import test from 'node:test'
import { Pool } from 'pg'

const url = process.env.TEST_DATABASE_URL
test(
  'a login in front of a domain keeps its passwords to itself',
  { skip: !url },
  async (t) => {
    process.env.DATABASE_URL = url
    process.env.PLATFORM_ENCRYPTION_KEY ??= randomBytes(32).toString('hex')
    const schema = `gates_${randomBytes(6).toString('hex')}`
    const admin = new Pool({ connectionString: url })
    await admin.query(`CREATE SCHEMA ${schema}`)
    const db = new Pool({
      connectionString: url,
      max: 1,
      options: `-c search_path=${schema}`,
    })
    t.after(async () => {
      await db.end()
      await admin.query(`DROP SCHEMA ${schema} CASCADE`)
      await admin.end()
    })
    await db.query(`CREATE TABLE migrations(version int PRIMARY KEY);
      CREATE TABLE users(id uuid PRIMARY KEY);
      CREATE TABLE connectors(id uuid PRIMARY KEY, capabilities text[] NOT NULL);`)
    const { demandGateKept, gateColumn, migrateGates, saveGate, withGates } =
      await import('./gates.js')
    await migrateGates(db as never)
    const user = '00000000-0000-4000-8000-000000000001',
      able = '00000000-0000-4000-8000-000000000002',
      old = '00000000-0000-4000-8000-000000000003'
    await db.query('INSERT INTO users VALUES($1)', [user])
    await db.query(
      "INSERT INTO connectors VALUES($1,'{gate-v1}'),($2,'{proxy}')",
      [able, old],
    )
    const name = 'app.example.com'
    const save = (connector: string, logins: object[]) =>
      saveGate(db as never, user, connector, name, {
        mode: 'form',
        open: ['/api'],
        logins: logins as never,
      })
    await assert.rejects(
      save(old, [{ username: '', password: 'long enough' }]),
      {
        status: 409,
      },
    )
    await assert.rejects(save(able, [{ username: 'alex' }]), { status: 400 })
    await save(able, [{ username: 'alex', password: 'long enough' }])
    const routes = [
      { config: { hostname: name } },
      { config: { hostname: 'b.c' } },
    ]
    const first = (await withGates(db as never, able, routes))[0]!.gate!
    assert.match(first.logins[0]!.hash, /^scrypt:/)
    // Without a new password, the old one and the logins made with it stay.
    await save(able, [
      { username: 'alex' },
      { username: 'sam', password: 'also long' },
    ])
    const second = (await withGates(db as never, able, routes))[0]!.gate!
    assert.deepEqual(second.logins[0], first.logins[0])
    assert.equal(second.secret, first.secret)
    // A server that would let everyone in does not get the domain at all.
    assert.deepEqual(await withGates(db as never, old, routes), [routes[1]])
    await assert.rejects(demandGateKept(db as never, name, old), {
      status: 409,
    })
    await demandGateKept(db as never, name, able)
    const shown = (await db.query(`SELECT ${gateColumn(`'${name}'`)}`)).rows[0]
    assert.deepEqual(shown.gate, {
      mode: 'form',
      open: ['/api'],
      logins: ['alex', 'sam'],
    })
  },
)
