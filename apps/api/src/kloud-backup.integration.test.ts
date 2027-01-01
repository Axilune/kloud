import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import {
  deriveKey,
  isEncrypted,
  newRecoveryCode,
  readRecoveryCode,
  seal,
  unseal,
} from './kloud-backup-file.js'

test('a backup file opens with its recovery code, and only whole', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'kloud-file-'))
  const at = (name: string) => join(folder, name)
  try {
    const code = newRecoveryCode()
    assert.match(code, /^([A-Z2-9]{4}-){7}[A-Z2-9]{4}$/)
    assert.equal(
      readRecoveryCode(` ${code.toLowerCase().replaceAll('-', ' ')}\n`),
      code.replaceAll('-', ''),
    )
    assert.equal(readRecoveryCode(code.slice(1)), null)
    const salt = randomBytes(16)
    const open = (text: string) => (own: Buffer) =>
      deriveKey(readRecoveryCode(text)!, own)
    const content = randomBytes(300_000)
    await writeFile(at('dump'), content)
    const details = {
      created: '2027-01-01T00:00:00.000Z',
      schema: 1,
      keys: { PLATFORM_ENCRYPTION_KEY: 'very-secret' },
      settings: {},
      rows: { 'public.users': 2 },
    }
    await seal(at('dump'), at('file'), details, {
      key: await deriveKey(readRecoveryCode(code)!, salt),
      salt,
    })
    assert.deepEqual(await unseal(at('file'), at('back'), open(code)), details)
    assert.ok((await readFile(at('back'))).equals(content))
    const file = await readFile(at('file'))
    assert.ok(!file.includes('very-secret'))
    await assert.rejects(
      unseal(at('file'), at('wrong'), open(newRecoveryCode())),
      /does not fit/,
    )
    file[file.length - 1000]! ^= 1
    await writeFile(at('changed'), file)
    await assert.rejects(unseal(at('changed'), at('b'), open(code)), /damaged/)
    await writeFile(at('short'), file.subarray(0, 5000))
    await assert.rejects(unseal(at('short'), at('b'), open(code)), /damaged/)
    await assert.rejects(
      unseal(at('dump'), at('b'), open(code)),
      /not a backup/,
    )
    // Without encryption it opens without a code, and is still checked.
    assert.equal(await isEncrypted(at('file')), true)
    await seal(at('dump'), at('open'), details, null)
    assert.equal(await isEncrypted(at('open')), false)
    assert.deepEqual(await unseal(at('open'), at('back2'), null), details)
    assert.ok((await readFile(at('back2'))).equals(content))
    await assert.rejects(unseal(at('file'), at('b'), null), /recovery code/)
    const open2 = await readFile(at('open'))
    open2[open2.length - 1000]! ^= 1
    await writeFile(at('open-changed'), open2)
    await assert.rejects(unseal(at('open-changed'), at('b'), null), /damaged/)
    // Nothing that failed leaves readable data behind.
    await assert.rejects(readFile(at('b')), /ENOENT/)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test(
  'backups of Kloud: only for operators, warnings, and copies on servers',
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const adminDb = new pg.Pool({
      connectionString: process.env.TEST_DATABASE_URL,
    })
    const schema = `kloudb_${randomUUID().replaceAll('-', '')}`
    await adminDb.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', `-c search_path=${schema}`)
    process.env.DATABASE_URL = url.href
    process.env.PLATFORM_ENCRYPTION_KEY = 'ef'.repeat(32)
    const folder = await mkdtemp(join(tmpdir(), 'kloud-backups-'))
    process.env.KLOUD_BACKUP_DIRECTORY = folder
    const { pool } = await import('./db.js'),
      { migrate, latestMigration } = await import('./migrate.js'),
      { app } = await import('./app.js'),
      { token, digest, publicOrigin } = await import('./security.js'),
      { checkSchedule, recoverBackups } = await import('./kloud-backup.js')
    const sessions = { admin: token(), member: token() }
    const credential = token()
    const host = randomUUID(),
      old = randomUUID()
    const request = async (
      path: string,
      method = 'GET',
      body?: unknown,
      who: 'admin' | 'member' = 'admin',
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
    const machine = (path: string, body?: unknown) =>
      app.request('/connectors/recovery/' + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { authorization: `Bearer ${credential}` },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    const warning = async (who: 'admin' | 'member' = 'admin') =>
      (await request('/attention', 'GET', undefined, who)).body.find(
        (item: any) => item.id === 'kloud:backup',
      )
    try {
      await migrate()
      assert.equal(
        (await pool.query('SELECT max(version) AS v FROM migrations')).rows[0]
          .v,
        latestMigration,
      )
      for (const [name, admin] of [
        ['admin', true],
        ['member', false],
      ] as const) {
        const id = randomUUID()
        await pool.query(
          'INSERT INTO users(id,username,admin) VALUES($1,$2,$3)',
          [id, name, admin],
        )
        await pool.query(
          "INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,now()+interval '1 hour')",
          [digest(sessions[name]), id],
        )
      }
      await pool.query(
        "INSERT INTO connectors(id,name,token,capabilities,seen) VALUES($1,'Home',$2,ARRAY['postgres','kloud-backup-v1'],now()),($3,'Old','x',ARRAY['postgres'],now())",
        [host, digest(credential), old],
      )
      for (const [path, method] of [
        ['/kloud-backup', 'GET'],
        ['/kloud-backup', 'PUT'],
        ['/kloud-backup/code', 'POST'],
        ['/kloud-backup/run', 'POST'],
        [`/kloud-backup/${randomUUID()}/file`, 'GET'],
      ] as const)
        assert.equal(
          (
            await request(
              path,
              method,
              method === 'PUT' ? {} : undefined,
              'member',
            )
          ).status,
          403,
          path,
        )
      assert.match((await warning()).title, /not backed up/)
      assert.equal(await warning('member'), undefined)

      const plan = {
        enabled: false,
        time: '03:30',
        timezone: 'Europe/Amsterdam',
        keep: 3,
        servers: [host],
      }
      assert.match(
        (await request('/kloud-backup', 'PUT', plan)).body.error,
        /recovery code/,
      )
      const { code } = (await request('/kloud-backup/code', 'POST')).body
      assert.equal(
        (await request('/kloud-backup', 'PUT', { ...plan, code: 'short' }))
          .status,
        400,
      )
      assert.match(
        (
          await request('/kloud-backup', 'PUT', {
            ...plan,
            code,
            servers: [old],
          })
        ).body.error,
        /Update the connector/,
      )
      assert.equal(
        (await request('/kloud-backup', 'PUT', { ...plan, code })).status,
        200,
      )
      await request('/kloud-backup', 'PUT', { ...plan, enabled: true })
      const saved = JSON.stringify((await request('/kloud-backup')).body)
      // The saved key and storage have names like encrypted_key.
      assert.ok(!saved.includes(code) && !saved.includes('encrypted_'))
      assert.equal(await warning(), undefined)

      // Encryption only goes off when asked, and comes back with a new code.
      const open = { ...plan, encrypted: false }
      const encrypted = async () =>
        (await request('/kloud-backup')).body.settings.encrypted
      assert.equal(await encrypted(), true)
      assert.equal(
        (await request('/kloud-backup', 'PUT', open, 'member')).status,
        403,
      )
      assert.equal(
        (await request('/kloud-backup', 'PUT', { ...open, code })).status,
        400,
      )
      assert.equal((await request('/kloud-backup', 'PUT', open)).status, 200)
      await request('/kloud-backup', 'PUT', plan)
      assert.equal(await encrypted(), false)
      assert.match(
        (await request('/kloud-backup', 'PUT', { ...plan, encrypted: true }))
          .body.error,
        /recovery code/,
      )
      await request('/kloud-backup', 'PUT', { ...plan, encrypted: true, code })
      assert.equal(await encrypted(), true)
      await request('/kloud-backup', 'PUT', { ...plan, enabled: true })

      // A backup that cannot be made says why, and is not kept.
      const path = process.env.PATH
      process.env.PATH = ''
      await pool.query(
        "UPDATE kloud_backup_settings SET next_run=now()-interval '1 minute'",
      )
      await checkSchedule()
      process.env.PATH = path
      assert.match((await warning()).detail, /pg_dump is missing/)
      assert.ok(
        (
          await pool.query(
            'SELECT next_run>now() AS later FROM kloud_backup_settings',
          )
        ).rows[0].later,
      )

      // The copy travels to the server in parts, and only to that server.
      const id = randomUUID(),
        name = 'kloud-2027-01-01-03-30-00.backup'
      await writeFile(join(folder, name), 'content')
      await pool.query(
        "INSERT INTO kloud_backups(id,name,state,finished,size,checksum,rows) VALUES($1,$2,'complete',now(),7,'sum',5)",
        [id, name],
      )
      await pool.query(
        "INSERT INTO kloud_backup_copies(backup,place,name,state) VALUES($1,$2,'Home','waiting')",
        [id, host],
      )
      const { job } = (await (await machine('claim', {})).json()) as any
      assert.deepEqual(
        [job.id, job.kind, job.parts, job.keep],
        [id, 'keep-kloud-backup', 1, 3],
      )
      assert.equal(await (await machine(`${id}/parts/0`)).text(), 'content')
      const result = { log: 'No space', result: {}, artifacts: [], pruned: [] }
      await machine(`${id}/result`, { state: 'failed', ...result })
      const copy = await warning()
      assert.match(copy.title, /Home has no copy/)
      assert.equal(copy.detail, 'No space')
      assert.equal((await machine(`${id}/parts/0`)).status, 404)
      await pool.query("UPDATE kloud_backup_copies SET state='waiting'")
      await machine('claim', {})
      await machine(`${id}/result`, { state: 'succeeded', ...result })
      assert.equal(await warning(), undefined)

      await pool.query(
        "UPDATE kloud_backups SET finished=now()-interval '2 days' WHERE id=$1",
        [id],
      )
      assert.match((await warning()).title, /late/)
      await pool.query(
        "INSERT INTO kloud_backups(id,name,state) VALUES($1,'x','running')",
        [randomUUID()],
      )
      await recoverBackups()
      assert.match((await warning()).detail, /restarted/)
    } finally {
      await pool.end()
      await adminDb.query(`DROP SCHEMA ${schema} CASCADE`)
      await adminDb.end()
      await rm(folder, { recursive: true, force: true })
    }
  },
)
