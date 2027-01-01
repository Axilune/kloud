/** Settings of a real ClickHouse, also ones that it refuses. Needs Docker. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  clickhouseDefaults,
  databaseContainer,
  databaseEngines,
} from '@kloud/protocol/databases'
import { readConfig } from './config.js'
import { executeDatabaseJob } from './database-jobs.js'

test(
  'ClickHouse uses new settings, and the old ones when they are wrong',
  { skip: !process.env.KLOUD_LIVE_CLICKHOUSE, timeout: 400000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'kloud-click-'))
    process.env.BACKUP_STAGING_ROOT = join(root, 'staging')
    const config = readConfig({
      API_URL: 'https://test.example',
      CONNECTOR_TOKEN: 'x'.repeat(43),
      DEPLOYMENTS_DIR: root,
    })
    const target = {
      resource: randomUUID(),
      project: `click-${randomUUID().slice(0, 8)}`,
      slug: 'demo',
      engine: 'clickhouse',
      version: databaseEngines.clickhouse.version,
      credentials: {
        username: 'kloud',
        database: 'app',
        password: randomBytes(32).toString('base64url'),
        adminPassword: randomBytes(32).toString('base64url'),
      },
    }
    const name = databaseContainer('clickhouse', target.resource)
    const docker = (...args: string[]) =>
      execFileSync('docker', args, { encoding: 'utf8' }).trim()
    const job = (kind: string, more: object = {}) =>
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
        AbortSignal.timeout(390000),
      ) as Promise<any>
    const ask = (query: string, admin = false) =>
      docker(
        'exec',
        '-e',
        `CLICKHOUSE_PASSWORD=${admin ? target.credentials.adminPassword : target.credentials.password}`,
        name,
        'clickhouse-client',
        admin ? '--user=admin' : '--user=kloud',
        `--query=${query}`,
      )
    const settings = {
      ...clickhouseDefaults,
      queries: 'off' as const,
      server: 7,
      connections: 77,
      custom: 'max_table_size_to_drop: 12345',
    }
    try {
      assert.equal((await job('create')).state, 'succeeded')
      ask('CREATE TABLE app.mine(a Int32) ENGINE=MergeTree ORDER BY a')
      ask('INSERT INTO app.mine VALUES(1)')
      const sizes = await job('log-sizes')
      assert.equal(sizes.state, 'succeeded', sizes.log)
      assert.ok(sizes.result.logs.server >= 0)

      const done = await job('configure', { settings })
      assert.equal(done.state, 'succeeded', done.log)
      const value = (key: string) =>
        ask(`SELECT getServerSetting('${key}')`, true)
      assert.equal(value('max_connections'), '77')
      assert.equal(value('max_table_size_to_drop'), '12345')
      ask('SELECT 42')
      const size = () =>
        ask(
          "SELECT sum(total_rows) FROM system.tables WHERE database='system' AND match(name,'^query_log')",
          true,
        )
      const before = size()
      ask('SELECT 43')
      ask('SYSTEM FLUSH LOGS', true)
      assert.equal(size(), before)

      await assert.rejects(
        job('configure', {
          settings: {
            ...settings,
            custom: '<clickhouse><broken></clickhouse>',
          },
        }),
        /The old ones are used again.*Tag mismatch/,
      )
      assert.equal(value('max_connections'), '77')

      for (const logs of ['queries', 'server']) {
        const cleared = await job('clear-logs', { logs })
        assert.equal(cleared.state, 'succeeded', cleared.log)
      }
      assert.equal(Number(size()), 0)
      assert.equal(ask('SELECT a FROM app.mine'), '1')
      const back = await job('configure', { settings: clickhouseDefaults })
      assert.equal(back.state, 'succeeded', back.log)
      ask('SYSTEM FLUSH LOGS', true)
      assert.ok(Number(size()) > 0)
    } finally {
      try {
        const volumes = docker(
          'inspect',
          '-f',
          '{{range .Mounts}}{{.Name}} {{end}}',
          name,
        )
        docker('rm', '-f', name)
        docker('volume', 'rm', ...volumes.split(' ').filter(Boolean))
      } catch {}
      await rm(root, { recursive: true, force: true })
    }
  },
)
