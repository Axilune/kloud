import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readConfig } from './config.js'
import { executeDatabaseJob } from './postgres-recovery.js'
import { openDatabases } from './database-public.js'

// Runs on the same throwaway Docker host as the shared space test.
test(
  'a database opens to the internet with only a username and password',
  { skip: !process.env.GUEST_LAN, timeout: 600000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'kloud-public-test-'))
    const config = readConfig({ ...process.env, DEPLOYMENTS_DIR: root })
    const signal = AbortSignal.timeout(580000)
    const docker = (...args: string[]) =>
      execFileSync('docker', args, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim()
    const databases = [true, false].map((guest) => ({
      guest,
      id: randomUUID(),
      project: `open-${randomUUID().slice(0, 8)}`,
      password: randomBytes(32).toString('base64url'),
      port: guest ? 26010 : 5432,
    }))
    const wanted = databases.map(({ id, project, port }) => ({
      id,
      project,
      port,
      sources: [] as string[],
      generation: randomUUID(),
    }))
    const gateway = docker(
      'network',
      'inspect',
      'bridge',
      '--format',
      '{{(index .IPAM.Config 0).Gateway}}',
    )
    const query = (port: number, user: string, password: string, sql: string) =>
      docker(
        'run',
        '--rm',
        '-e',
        `PGPASSWORD=${password}`,
        '-e',
        'PGCONNECT_TIMEOUT=5',
        'postgres:17.6-alpine',
        'psql',
        `host=${gateway} port=${port} user=${user} dbname=app`,
        '-Atc',
        sql,
      )
    const scheme = 'SHOW password_encryption'
    try {
      for (const { guest, id, project, password } of databases) {
        const job: any = {
          id: randomUUID(),
          resource: id,
          project,
          slug: 'main',
          version: '17.6',
          kind: 'create',
          credentials: {
            username: 'kloud',
            database: 'app',
            password,
            adminPassword: randomBytes(32).toString('base64url'),
          },
          ...(guest
            ? {
                guest: {
                  memory_mb: 256,
                  cpus: 1,
                  ports: { from: 26000, to: 26010 },
                },
              }
            : {}),
        }
        const result = await executeDatabaseJob(
          job,
          config,
          signal,
          async () => {
            throw new Error('unused')
          },
        )
        assert.equal(result.state, 'succeeded', JSON.stringify(result))
      }
      for (const { port, password } of databases)
        assert.throws(() => query(port, 'kloud', password, scheme))

      const reports = await openDatabases(config, signal, wanted)
      assert.deepEqual(
        reports.map((item) => item.error),
        [null, null],
      )
      await new Promise((resolve) => setTimeout(resolve, 3000))
      for (const { id, port, password } of databases) {
        assert.equal(query(port, 'kloud', password, scheme), 'scram-sha-256')
        assert.throws(() => query(port, 'kloud', 'wrong', scheme))
        assert.throws(() => query(port, 'postgres', '', scheme))
        assert.match(
          docker(
            'exec',
            `kloud-postgres-${id}`,
            'cat',
            '/var/lib/postgresql/data/pg_hba.conf',
          ),
          /^host all all all scram-sha-256$/m,
        )
      }
      // The database gets another address, and visitors do not notice.
      docker('restart', `kloud-postgres-${wanted[0]!.id}`)
      await new Promise((resolve) => setTimeout(resolve, 4000))
      query(26010, 'kloud', databases[0]!.password, scheme)

      const taken = { ...wanted[1]!, port: 26010 }
      const [, conflict] = await openDatabases(config, signal, [
        wanted[0]!,
        taken,
      ])
      assert.match(conflict!.error!, /Port 26010 is already used/)
      const limited = { ...wanted[0]!, sources: ['203.0.113.0/24'] }
      await openDatabases(config, signal, [limited])
      await new Promise((resolve) => setTimeout(resolve, 3000))
      assert.throws(() => query(26010, 'kloud', databases[0]!.password, scheme))
      await openDatabases(config, signal, [])
      assert.equal(
        docker('ps', '-aq', '--filter', 'label=kloud.database-public'),
        '',
      )
    } finally {
      await openDatabases(config, signal, []).catch(() => {})
      await rm(root, { recursive: true, force: true })
    }
  },
)
