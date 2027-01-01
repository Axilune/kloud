/** The whole way of a backup, for each type of database, on a real Docker. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  databaseContainer,
  databaseEngines,
  type DatabaseEngine,
} from '@kloud/protocol/databases'
import { libsqlToken } from '@kloud/protocol/libsql'
import { libsqlCommand } from './database-engines.js'
import { readConfig } from './config.js'
import { executeDatabaseJob } from './database-jobs.js'

interface Fixture {
  /** Fills the first database, as the person who owns it. */
  seed: string[]
  /** Leaves something in the second one that a full restore removes. */
  other: string[]
  /** Answers the same for both after a restore. */
  check: string[]
  table?: string
  rest?: string
  /** Empties `table` and adds to `rest`, to see what a partial restore does. */
  spoil?: string[]
  count?: (name: string) => string[]
  env: (password: string) => Record<string, string>
  garbage: Buffer
}
const sql = (client: string): Fixture => {
  const run = (text: string) => [client, '-ukloud', '-N', 'app', '-e', text]
  return {
    seed: run(
      "CREATE TABLE users(id INT PRIMARY KEY AUTO_INCREMENT,name VARCHAR(50),pic BLOB,UNIQUE KEY by_name(name)); INSERT INTO users(name,pic) VALUES('Zoë 🎉 /*! DEFINER=`a`@`b`',x'00ff27'),('line\\nbreak',NULL); CREATE TABLE `odd name`(a INT); INSERT INTO `odd name` VALUES(7); CREATE VIEW names AS SELECT name FROM users; CREATE TRIGGER loud BEFORE INSERT ON users FOR EACH ROW SET NEW.name=UPPER(NEW.name); CREATE PROCEDURE hello() SELECT 'hi'; CREATE FUNCTION two() RETURNS INT DETERMINISTIC RETURN 2;",
    ),
    other: run('CREATE TABLE leftover(a INT); CREATE TABLE users(b INT);'),
    check: run(
      "SELECT id,HEX(name),HEX(pic) FROM users ORDER BY id; SELECT * FROM `odd name`; SELECT COUNT(*) FROM names; SELECT two(); CALL hello(); SELECT table_name FROM information_schema.tables WHERE table_schema='app' ORDER BY 1; SELECT DISTINCT index_name FROM information_schema.statistics WHERE table_schema='app' ORDER BY 1; SELECT trigger_name FROM information_schema.triggers WHERE trigger_schema='app'",
    ),
    table: 'users',
    rest: 'odd name',
    spoil: run('DELETE FROM users; INSERT INTO `odd name` VALUES(8);'),
    count: (name) => run(`SELECT COUNT(*) FROM \`${name}\``),
    env: (password) => ({ MYSQL_PWD: password }),
    garbage: Buffer.from(
      '-- MySQL dump 10.13\nCREATE TABLE `x` (a INT);\nNOT SQL AT ALL;\n-- Dump completed\n',
    ),
  }
}
const mongo = (script: string) => [
  'bash',
  '-c',
  `mongosh --quiet "mongodb://kloud:$PASSWORD@127.0.0.1:27017/app" --eval '${script}'`,
]
const click = (...queries: string[]) => [
  'clickhouse-client',
  '--user=kloud',
  '--multiquery',
  `--query=${queries.join('; ')}`,
]
const keyValue = (name: string): Fixture => ({
  seed: [
    'sh',
    '-c',
    `c="${name}-cli --no-auth-warning"; $c set a 1; $c rpush list x y z; $c hset map f v; $c set later 1 EX 90000; $c -n 3 set other db3`,
  ],
  other: [`${name}-cli`, '--no-auth-warning', 'set', 'leftover', '1'],
  check: [
    'sh',
    '-c',
    `c="${name}-cli --no-auth-warning"; $c get a; $c lrange list 0 -1; $c hget map f; $c exists later leftover; [ "$($c ttl later)" -gt 80000 ] && echo expires; $c -n 3 get other; $c dbsize`,
  ],
  env: (password) => ({ REDISCLI_AUTH: password }),
  garbage: Buffer.from('REDIS0009 and then nothing that makes sense'),
})
const fixtures: Record<DatabaseEngine, Fixture> = {
  postgres: {
    seed: [
      'psql',
      '-Ukloud',
      'app',
      '-c',
      `CREATE TABLE users(id serial PRIMARY KEY,name text UNIQUE); INSERT INTO users(name) VALUES('Zoë'),('b'); CREATE SCHEMA more; CREATE TABLE more."Odd name"(a int); INSERT INTO more."Odd name" VALUES(7); CREATE VIEW names AS SELECT name FROM users;`,
    ],
    other: [
      'psql',
      '-Ukloud',
      'app',
      '-c',
      'CREATE TABLE leftover(a int); CREATE TABLE users(b int)',
    ],
    check: [
      'psql',
      '-Ukloud',
      'app',
      '-Atc',
      `SELECT * FROM users ORDER BY id; SELECT * FROM more."Odd name"; SELECT count(*) FROM names; SELECT nextval('users_id_seq'); SELECT schemaname,tablename,tableowner FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema') ORDER BY 1,2; SELECT indexname FROM pg_indexes WHERE schemaname='public' ORDER BY 1`,
    ],
    table: 'more."Odd name"',
    rest: 'public.users',
    spoil: [
      'psql',
      '-Ukloud',
      'app',
      '-c',
      `DELETE FROM more."Odd name"; INSERT INTO users(name) VALUES('c')`,
    ],
    count: (name) => [
      'psql',
      '-Ukloud',
      'app',
      '-Atc',
      `SELECT count(*) FROM ${name}`,
    ],
    env: (password) => ({ PGPASSWORD: password }),
    garbage: Buffer.from('PGDMP and then nothing that makes sense'),
  },
  mysql: sql('mysql'),
  mariadb: sql('mariadb'),
  mongodb: {
    seed: mongo(
      'db.users.insertMany([{_id:1,name:"Zoë",at:new Date(0)},{_id:2,n:NumberLong(5)}]);db.users.createIndex({name:1},{unique:true,sparse:true,name:"by_name"});db.getCollection("odd name").insertOne({_id:7});db.createView("names","users",[{$project:{name:1}}]);db.createCollection("strict",{validator:{a:{$type:"int"}}})',
    ),
    other: mongo('db.leftover.insertOne({});db.users.insertOne({_id:99})'),
    check: mongo(
      'print(EJSON.stringify([db.users.find().sort({_id:1}).toArray(),db.getCollection("odd name").find().toArray(),db.names.countDocuments(),db.users.getIndexes().map(i=>i.name),db.getCollectionInfos().map(c=>[c.name,c.type,c.options.validator??null]).sort()]))',
    ),
    table: 'users',
    rest: 'odd name',
    spoil: mongo(
      'db.users.deleteMany({});db.getCollection("odd name").insertOne({_id:8})',
    ),
    count: (name) =>
      mongo(`print(db.getCollection("${name}").countDocuments())`),
    env: (password) => ({ PASSWORD: password }),
    garbage: Buffer.from([0x6d, 0xe2, 0x99, 0x81, 9, 9, 9, 9, 9]),
  },
  clickhouse: {
    seed: click(
      'CREATE TABLE users(id UInt32,name String,INDEX by_name name TYPE bloom_filter) ENGINE=MergeTree ORDER BY id',
      "INSERT INTO users VALUES(1,'Zoë'),(2,'b')",
      'CREATE TABLE `odd name`(a Int8) ENGINE=MergeTree ORDER BY a',
      'INSERT INTO `odd name` VALUES(7)',
      'CREATE VIEW names AS SELECT name FROM users',
      'CREATE MATERIALIZED VIEW totals ENGINE=SummingMergeTree ORDER BY id AS SELECT id,1 AS n FROM users',
      "INSERT INTO users VALUES(3,'c')",
    ),
    other: click(
      'CREATE TABLE leftover(a Int8) ENGINE=MergeTree ORDER BY a',
      'CREATE TABLE users(b Int8) ENGINE=MergeTree ORDER BY b',
      'INSERT INTO users VALUES(1)',
    ),
    check: click(
      'SELECT * FROM users ORDER BY id',
      'SELECT * FROM `odd name`',
      'SELECT count() FROM names',
      'SELECT id,n FROM totals ORDER BY id',
      "SELECT name,engine FROM system.tables WHERE database='app' AND name NOT LIKE '.inner%' ORDER BY name",
      'SHOW CREATE TABLE users',
    ),
    table: 'users',
    rest: 'odd name',
    spoil: click('TRUNCATE TABLE users', 'INSERT INTO `odd name` VALUES(8)'),
    count: (name) => click(`SELECT count() FROM \`${name}\``),
    env: (password) => ({ CLICKHOUSE_PASSWORD: password }),
    garbage: Buffer.from('PK and then nothing that makes sense'),
  },
  libsql: {
    seed: libsqlCommand([
      'CREATE TABLE users(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT UNIQUE,pic BLOB,score REAL)',
      "INSERT INTO users(name,pic,score) VALUES('Zoë 🎉; it''s',x'00ff27',1.5),('line\nbreak; END; -- no\n/*',NULL,9e999),('inf',NULL,-2.0)",
      'CREATE TABLE "odd name"(a INTEGER REFERENCES users(id))',
      'INSERT INTO "odd name" VALUES(1)',
      'CREATE VIEW names AS SELECT name FROM users',
      "CREATE TRIGGER loud AFTER INSERT ON users BEGIN UPDATE users SET name=upper(name) WHERE id=new.id; SELECT CASE WHEN 1 THEN ';' END; END",
      'CREATE VIRTUAL TABLE search USING fts5(text)',
      "INSERT INTO search VALUES('hello world')",
      'CREATE TABLE points(id INTEGER PRIMARY KEY,at F32_BLOB(3))',
      "INSERT INTO points VALUES(1,vector('[1,2,3]')),(2,vector('[3,2,1]'))",
      'CREATE INDEX near ON points(libsql_vector_idx(at))',
    ]),
    other: libsqlCommand([
      'CREATE TABLE leftover(a INT)',
      'CREATE TABLE users(b INT)',
      'CREATE VIEW names AS SELECT 1 AS other',
    ]),
    check: [
      'bash',
      '-o',
      'pipefail',
      '-c',
      `"$@" | sed -E 's/"(baton|base_url|last_insert_rowid|replication_index)":("[^"]*"|null)//g;s/"(affected_row_count|rows_read|rows_written|query_duration_ms)":[0-9.]+//g'`,
      '-',
      ...libsqlCommand([
        'SELECT id,name,hex(pic),score,typeof(score) FROM users ORDER BY id',
        'SELECT * FROM "odd name"',
        'SELECT count(*) FROM names',
        'SELECT seq FROM sqlite_sequence',
        "SELECT * FROM search WHERE search MATCH 'hello'",
        "SELECT id FROM vector_top_k('near',vector('[3,2,1]'),1)",
        'SELECT type,name FROM sqlite_schema ORDER BY 1,2',
      ]),
    ],
    table: 'users',
    rest: 'odd name',
    spoil: libsqlCommand([
      'PRAGMA foreign_keys=OFF',
      'DELETE FROM users',
      'INSERT INTO "odd name" VALUES(8)',
    ]),
    count: (name) => [
      'bash',
      '-o',
      'pipefail',
      '-c',
      `"$@" | grep -oE '"rows":\\[\\[\\{"type":"integer","value":"[0-9]+' | grep -oE '[0-9]+$'`,
      '-',
      ...libsqlCommand([`SELECT count(*) FROM "${name}"`]),
    ],
    env: (password) => ({
      LIBSQL_TOKEN: password === 'wrong' ? password : libsqlToken(password),
    }),
    garbage: Buffer.from(
      'BEGIN TRANSACTION;\nCREATE TABLE x(a);\nINSERT INTO nowhere VALUES(1);\nCOMMIT;\n',
    ),
  },
  redis: keyValue('redis'),
  valkey: keyValue('valkey'),
  keydb: keyValue('keydb'),
}
const wanted = (process.env.RUN_DATABASE_ENGINES ?? '').split(',')
for (const engine of Object.keys(fixtures) as DatabaseEngine[])
  test(
    `live ${databaseEngines[engine].label}: back up, download, upload and restore into another one`,
    {
      skip: !wanted.includes(engine) && !wanted.includes('all'),
      timeout: 900000,
    },
    async () => {
      const fixture = fixtures[engine]
      const root = await mkdtemp(join(tmpdir(), 'kloud-engines-'))
      process.env.BACKUP_DISK_ROOT = join(root, 'backups')
      process.env.BACKUP_STAGING_ROOT = join(root, 'staging')
      await mkdir(process.env.BACKUP_DISK_ROOT)
      const config = readConfig({ ...process.env, DEPLOYMENTS_DIR: root })
      const project = `engines-${randomUUID().slice(0, 8)}`
      const signal = AbortSignal.timeout(880000)
      const docker = (args: string[], env: Record<string, string> = {}) =>
        execFileSync(
          'docker',
          ['--host', `unix://${config.dockerSocket}`, ...args],
          {
            encoding: 'utf8',
            timeout: 120000,
            env: { ...process.env, ...env },
          },
        ).trim()
      const resource = () => ({
        resource: randomUUID(),
        project,
        slug: 'demo',
        engine,
        version: databaseEngines[engine].version,
        credentials: {
          username: 'kloud',
          database: 'app',
          password: randomBytes(32).toString('base64url'),
          adminPassword: randomBytes(32).toString('base64url'),
        },
        // What a friend's space gets, so the limits are part of the test.
        guest: {
          memory_mb: databaseEngines[engine].memory_mb,
          cpus: 1,
          ports: null,
        },
      })
      type Target = ReturnType<typeof resource>
      const parts: Uint8Array[] = []
      const job = (target: Target, kind: string, more: object = {}) =>
        executeDatabaseJob(
          {
            ...target,
            id: randomUUID(),
            kind,
            backup: null,
            archive: null,
            upload: null,
            ...more,
          },
          { ...config },
          signal,
          {
            archive: async () => {
              throw new Error('Not expected')
            },
            part: async (index) => parts[index]!,
            send: async (index, content) => {
              parts[index] = Uint8Array.from(content)
            },
          },
        ) as Promise<any>
      const ask = (target: Target, command: string[]) => {
        const env = fixture.env(target.credentials.password)
        return docker(
          [
            'exec',
            ...Object.keys(env).flatMap((name) => ['-e', name]),
            databaseContainer(engine, target.resource),
            ...command,
          ],
          env,
        )
      }
      const place = {
        destination: randomUUID(),
        config: { kind: 'disk', root: '' },
        maxBytes: Number.MAX_SAFE_INTEGER,
        minimumPoints: 1,
        reserveBytes: 0,
        keep: 3,
        points: [],
      }
      const backup = async (target: Target, tables: string[] | null = null) => {
        const done = await job(target, 'backup', {
          backup: { id: target.resource, destinations: [place], tables },
        })
        assert.equal(done.state, 'succeeded', done.log)
        return done.artifacts[0].metadata
      }
      const upload = (bytes: Uint8Array[]) => {
        parts.splice(0, parts.length, ...bytes)
        const hash = createHash('sha256')
        for (const part of bytes) hash.update(part)
        return { parts: bytes.length, checksum: hash.digest('hex') }
      }
      const first = resource(),
        second = resource()
      const undo = (target: Target) => ({
        backup: { id: target.resource, destinations: [place] },
      })
      try {
        for (const target of [first, second])
          assert.equal((await job(target, 'create')).state, 'succeeded')
        // Nobody gets in without the password. PostgreSQL trusts its own socket.
        if (engine !== 'postgres') {
          let answer = 'denied'
          try {
            answer = ask(
              {
                ...first,
                credentials: { ...first.credentials, password: 'wrong' },
              },
              fixture.check,
            )
          } catch {}
          assert.match(answer, /NOAUTH|denied/i)
        }
        ask(first, fixture.seed)
        ask(second, fixture.other)
        const expected = ask(first, fixture.check)
        if (engine === 'postgres')
          // Reading the next number of a sequence also moves it on.
          ask(first, [
            'psql',
            '-Ukloud',
            'app',
            '-c',
            "SELECT setval('users_id_seq',2)",
          ])

        const archive = await backup(first)
        const source = { ...archive, destination: place.config }
        const sent = await job(first, 'export', { archive: source })
        const transfer = upload(parts.slice(0, sent.result.parts))
        assert.equal(transfer.checksum, archive.checksum)
        const seen = await job(second, 'inspect', { transfer })
        assert.equal(seen.state, 'succeeded')
        if (fixture.table) {
          assert.ok(
            seen.result.source.items.length >= 2 &&
              seen.result.current.some((item: any) =>
                item.name.endsWith('leftover'),
              ),
          )
        } else assert.equal(seen.result.current, null)
        const restored = await job(second, 'replace', {
          transfer,
          all: true,
          ...undo(second),
        })
        assert.equal(restored.state, 'succeeded', restored.log)
        assert.equal(ask(second, fixture.check), expected)

        // A damaged file changes nothing.
        const broken = upload([Uint8Array.from(fixture.garbage)])
        const refused = await job(second, 'replace', {
          transfer: broken,
          all: true,
          ...undo(second),
        }).catch((error) => ({ state: 'failed', log: error.message }))
        assert.equal(refused.state, 'failed')
        if (engine === 'postgres')
          ask(second, [
            'psql',
            '-Ukloud',
            'app',
            '-c',
            "SELECT setval('users_id_seq',2)",
          ])
        assert.equal(ask(second, fixture.check), expected, refused.log)

        // The restore point from before brings the old data back.
        const before = restored.artifacts[0].metadata
        assert.equal(before.before_restore, true)
        const undone = await job(second, 'replace', {
          archive: { ...before, destination: place.config },
          all: true,
          ...undo(second),
        })
        assert.equal(undone.state, 'succeeded', undone.log)
        if (fixture.table)
          assert.ok(
            (await job(second, 'tables')).result.items.some((item: any) =>
              item.name.endsWith('leftover'),
            ),
          )
        else assert.notEqual(ask(second, fixture.check), expected)

        if (fixture.table) {
          await job(second, 'replace', {
            archive: source,
            all: true,
            ...undo(second),
          })
          const part = await backup(second, [fixture.table])
          assert.equal(part.partial, true)
          ask(second, fixture.spoil!)
          const some = await job(second, 'replace', {
            archive: { ...part, destination: place.config },
            all: false,
            ...undo(second),
          })
          assert.equal(some.state, 'succeeded', some.log)
          assert.notEqual(ask(second, fixture.count!(fixture.table)), '0')
          assert.equal(
            ask(second, fixture.count!(fixture.rest!)),
            engine === 'postgres' ? '3' : '2',
          )
          await assert.rejects(
            backup(second, ['nothing']),
            /Not in the database/,
          )
        } else await assert.rejects(backup(second, ['nothing']), /as a whole/)
        await job(first, 'delete-archive', { archive: source })
        await assert.rejects(job(first, 'export', { archive: source }))
      } finally {
        for (const target of [first, second]) {
          const name = databaseContainer(engine, target.resource)
          try {
            docker(['rm', '--force', '--volumes', name])
            docker(['volume', 'rm', name])
          } catch {}
        }
        try {
          docker(['network', 'rm', `kloud-db-${project}`])
        } catch {}
        await rm(root, { recursive: true, force: true })
      }
    },
  )
