/** Updates of a real PostgreSQL, also one that breaks off. Needs Docker. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { databaseContainer, offeredVersions } from '@kloud/protocol/databases'
import { readConfig } from './config.js'
import { executeDatabaseJob } from './database-jobs.js'

const live = { skip: !process.env.KLOUD_LIVE_POSTGRES, timeout: 600000 }
const docker = (...args: string[]) => {
  const done = spawnSync('docker', args, { encoding: 'utf8' })
  if (done.status) throw new Error(done.stderr)
  return done.stdout.trim()
}
async function database(version: string) {
  const root = await mkdtemp(join(tmpdir(), 'kloud-pg-'))
  process.env.BACKUP_STAGING_ROOT = join(root, 'staging')
  const config = readConfig({
    API_URL: 'https://test.example',
    CONNECTOR_TOKEN: 'x'.repeat(43),
    DEPLOYMENTS_DIR: root,
  })
  const target = {
    resource: randomUUID(),
    project: `pg-${randomUUID().slice(0, 8)}`,
    slug: 'demo',
    engine: 'postgres',
    version,
    credentials: {
      username: 'kloud',
      database: 'app',
      password: randomBytes(32).toString('base64url'),
      adminPassword: randomBytes(32).toString('base64url'),
    },
  }
  const name = databaseContainer('postgres', target.resource)
  const network = `kloud-db-${target.project}`
  return {
    name,
    network,
    target,
    job: (kind: string, more: object = {}, signal?: AbortSignal) =>
      executeDatabaseJob(
        {
          ...target,
          id: randomUUID(),
          kind,
          backup: null,
          archive: null,
          upload: null,
          ...more,
        } as any,
        config,
        signal ?? AbortSignal.timeout(590000),
        {} as any,
      ) as Promise<any>,
    ask: (query: string) =>
      docker(
        'exec',
        '-e',
        `PGPASSWORD=${target.credentials.password}`,
        name,
        'psql',
        '--host=127.0.0.1',
        '--username=kloud',
        '--dbname=app',
        '-tAc',
        query,
      ),
    async clean() {
      for (const item of [name, `${name}-before-update`])
        try {
          docker('rm', '--force', item)
        } catch {}
      docker('volume', 'rm', '--force', name)
      for (const item of [network, `${network}-extra`])
        try {
          docker('network', 'rm', item)
        } catch {}
      await rm(root, { recursive: true, force: true })
    },
  }
}
const exists = (name: string) =>
  !!docker('ps', '--all', '--quiet', '--filter', `name=^${name}$`)

test('PostgreSQL 17.6 updates and keeps its data', live, async () => {
  const db = await database('17.6')
  const { name, ask, job } = db
  const old = `${name}-before-update`
  try {
    assert.equal((await job('create')).state, 'succeeded')
    ask(
      "CREATE TABLE t(a char(4), tags text[], b bpchar); CREATE INDEX t_tags ON t USING gin(tags); CREATE INDEX t_b ON t(b); INSERT INTO t SELECT 'x', ARRAY[g::text], g::text FROM generate_series(1,500) g",
    )
    docker('network', 'create', `${db.network}-extra`)
    docker(
      'network',
      'connect',
      '--alias',
      'extra',
      `${db.network}-extra`,
      name,
    )
    const count = () => ask('SELECT count(*) FROM t')
    const file = () => ask("SELECT pg_relation_filenode('t_tags')")
    const before = file()

    // Stopped halfway: the old one runs again.
    const stop = new AbortController()
    const broken = job('update', { to: '17.12' }, stop.signal)
    broken.catch(() => {})
    while (!exists(old)) await delay(20)
    stop.abort()
    await assert.rejects(broken, /It runs 17\.6 again/)
    assert.equal(exists(old), false)
    await delay(4000)
    assert.match(ask('SHOW server_version'), /^17\.6/)
    assert.equal(count(), '500')

    // The connector itself went away: checking the server puts it back.
    docker('stop', name)
    docker('rename', name, old)
    docker(
      'create',
      '--name',
      name,
      '--label',
      `kloud.database=${db.target.resource}`,
      '--label',
      `kloud.project=${db.target.project}`,
      'postgres:17.6-alpine',
    )
    const check = () =>
      job('reconcile', {
        reconciliation: { unknown_job: randomUUID(), unknown_kind: 'update' },
      })
    // It may still be starting, which the check says instead of guessing.
    await check().catch(() => {})
    await delay(8000)
    assert.equal((await check()).result.running, true)
    assert.equal(exists(old), false)
    assert.equal(count(), '500')

    await assert.rejects(job('update', { to: '18.7' }), /cannot use the data/)
    const done = await job('update', { to: '17.12' })
    assert.equal(done.state, 'succeeded')
    assert.equal(done.log, '')
    assert.match(ask('SHOW server_version'), /^17\.12/)
    assert.equal(count(), '500')
    assert.notEqual(file(), before)
    assert.equal(exists(old), false)
    const data = JSON.parse(docker('inspect', name))[0]
    assert.ok(data.Config.Env.includes('PG_VERSION=17.12'))
    assert.deepEqual(Object.keys(data.NetworkSettings.Networks).sort(), [
      db.network,
      `${db.network}-extra`,
    ])
    assert.ok(
      data.NetworkSettings.Networks[`${db.network}-extra`].Aliases.includes(
        'extra',
      ),
    )
    assert.ok(data.NetworkSettings.Networks[db.network].Aliases.includes(name))
  } finally {
    await db.clean()
  }
})

for (const version of offeredVersions('postgres'))
  test(`PostgreSQL ${version} keeps its data in its volume`, live, async () => {
    const db = await database(version)
    try {
      assert.equal((await db.job('create')).state, 'succeeded')
      db.ask('CREATE TABLE t AS SELECT generate_series(1,10) a')
      assert.match(db.ask('SHOW server_version'), new RegExp(`^${version}`))
      const mounts = JSON.parse(docker('inspect', db.name))[0].Mounts
      // An anonymous volume would mean that the image writes somewhere else.
      assert.deepEqual(
        mounts.map((item: any) => item.Name),
        [db.name],
      )
      assert.ok(
        Number(
          docker(
            'run',
            '--rm',
            '--volume',
            `${db.name}:/v`,
            `postgres:${version}-alpine`,
            'sh',
            '-c',
            'find /v -name PG_VERSION | wc -l',
          ),
        ) > 0,
      )
      assert.equal((await db.job('tables')).result.items[0].name, 'public.t')
    } finally {
      await db.clean()
    }
  })
