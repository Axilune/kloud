/** How each type of database is started, backed up and restored. */
import { createReadStream, createWriteStream } from 'node:fs'
import { open } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { createGunzip, createGzip } from 'node:zlib'
import {
  clickhouseLogs,
  databaseEngines,
  type ClickhouseSettings,
  restoreProblem,
  type BackupOrigin,
  type DatabaseEngine,
} from '@kloud/protocol/databases'
import { libsqlPublicKey, libsqlToken } from '@kloud/protocol/libsql'
import {
  belongings,
  outline,
  quoteName,
  readStatements,
  restoreStatements,
  tablesOf,
} from './libsql.js'

export interface Credentials {
  username: string
  password: string
  adminPassword: string
  database: string
}
export interface Item {
  name: string
  bytes: number
}
export interface Contents extends BackupOrigin {
  /** Null when the file does not say. */
  items: string[] | null
  extensions?: string[]
  /** The database the file was made from, when its tool needs to know. */
  database?: string
}
export interface ExecOptions {
  env?: Record<string, string>
  /** A file on the connector that the command reads or that gets its output. */
  input?: string
  output?: string
  user?: string
}
export interface Context {
  container: string
  credentials: Credentials
  /** Unique for each job. */
  id: string
  signal: AbortSignal
  exec: (command: string[], options?: ExecOptions) => Promise<string>
  copy: (from: string, to: string) => Promise<unknown>
  act: (action: 'start' | 'stop') => Promise<unknown>
  /** False when it stopped, or when Docker starts it again and again. */
  running: () => Promise<boolean>
  /** What the database wrote since it was last started. */
  logs: () => Promise<string>
}
export interface RestoreChoice {
  /** Everything in the database goes, or only what the file holds. */
  all: boolean
  contents: Contents
}
export interface Driver {
  env: (credentials: Credentials) => string[]
  command?: string[]
  /** Settings with a password in them, which stay out of the command. */
  settings?: {
    path: string
    text: (credentials: Credentials, memory: number | null) => string
  }
  /** Where its volume goes, which can depend on the version. */
  data: string | ((version: string) => string)
  health: string
  prepare?: (context: Context) => Promise<unknown>
  /** What a new version asks for, with the data that is already there. */
  updated?: (context: Context) => Promise<unknown>
  ready?: (context: Context) => Promise<boolean>
  items?: (context: Context) => Promise<Item[]>
  size: (context: Context) => Promise<number>
  dump: (
    context: Context,
    path: string,
    items: string[] | null,
  ) => Promise<void>
  inspect: (context: Context, path: string) => Promise<Contents>
  /** True when a failed restore leaves the old data as it was. */
  atomic: boolean
  restore: (
    context: Context,
    path: string,
    choice: RestoreChoice,
  ) => Promise<unknown>
}

const secret = /^[A-Za-z0-9_-]{43}$/
export function demandSecrets(credentials: Credentials) {
  if (
    !secret.test(credentials.password) ||
    !secret.test(credentials.adminPassword)
  )
    throw new Error('Invalid generated database password')
}
/** One argument for `sh -c`. */
const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`
const lines = (text: string) => text.split('\n').filter(Boolean)
async function start(path: string, length: number) {
  const file = await open(path, 'r')
  try {
    const bytes = Buffer.alloc(length)
    const { bytesRead } = await file.read(bytes, 0, length, 0)
    return bytes.subarray(0, bytesRead)
  } finally {
    await file.close()
  }
}
const zipped = async (path: string) =>
  (await start(path, 2)).equals(Buffer.from([0x1f, 0x8b]))
const unreadable = (what: string) =>
  new Error(`This file is not a ${what}, or it is damaged`)

// --- PostgreSQL

const pgEnv = (context: Context, admin: boolean) => ({
  PGPASSWORD: admin
    ? context.credentials.adminPassword
    : context.credentials.password,
})
const psql = (
  context: Context,
  sql: string,
  { admin = false, database = 'app' } = {},
) =>
  context.exec(
    [
      'psql',
      `--username=${admin ? 'postgres' : 'kloud'}`,
      `--dbname=${database}`,
      '--set=ON_ERROR_STOP=1',
      '--tuples-only',
      '--no-align',
      '--command',
      sql,
    ],
    { env: pgEnv(context, admin) },
  )
export function archiveVersions(list: string) {
  const source = /Dumped from database version:\s*([\d.]+)/.exec(list)?.[1],
    client = /Dumped by pg_dump version:\s*([\d.]+)/.exec(list)?.[1]
  if (!source || !client)
    throw new Error(
      'Archive does not expose its source and dump-client versions',
    )
  const extensions = [
    ...list.matchAll(/\bEXTENSION\s+-\s+([A-Za-z_][A-Za-z0-9_-]*)/g),
  ].map((m) => m[1]!)
  return {
    sourceVersion: source,
    dumpClientVersion: client,
    extensions: [...new Set(extensions)],
  }
}
/** Gives `database` what an archive needs before kloud may restore into it. */
async function extensions(
  context: Context,
  database: string,
  wanted: string[],
) {
  if (!wanted.length) return
  const available = lines(
    await psql(context, 'SELECT name FROM pg_available_extensions', {
      admin: true,
    }),
  )
  const missing = wanted.filter((name) => !available.includes(name))
  if (missing.length)
    throw new Error(`Target lacks required extensions: ${missing.join(', ')}`)
  for (const name of wanted)
    await psql(context, `CREATE EXTENSION IF NOT EXISTS "${name}";`, {
      admin: true,
      database,
    })
}
const postgres: Driver = {
  env: (credentials) => [
    `POSTGRES_PASSWORD=${credentials.adminPassword}`,
    'POSTGRES_USER=postgres',
    'POSTGRES_DB=postgres',
  ],
  // From 18 on the image keeps each version in a folder of its own.
  data: (version) =>
    Number.parseInt(version) >= 18
      ? '/var/lib/postgresql'
      : '/var/lib/postgresql/data',
  health: 'pg_isready -U postgres -d postgres',
  atomic: true,
  async prepare(context) {
    await psql(
      context,
      `CREATE ROLE kloud LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '${context.credentials.password}';`,
      { admin: true, database: 'postgres' },
    )
    await psql(context, 'CREATE DATABASE app OWNER kloud TEMPLATE template0', {
      admin: true,
      database: 'postgres',
    })
  },
  // Releases up to 17.12 fix indexes that may miss rows: those of GIN, of
  // char columns without a length, and of some extensions. Building them again
  // is the advice of their release notes, and nobody has to wait for it.
  async updated(context) {
    const admin = { admin: true, database: 'app' }
    const indexes = lines(
      await psql(
        context,
        `SELECT DISTINCT format('%I.%I',n.nspname,c.relname) FROM pg_index i
         JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_am a ON a.oid=c.relam
         WHERE c.relkind='i' AND i.indisvalid AND NOT i.indisexclusion AND n.nspname !~ '^pg_' AND (a.amname='gin'
           OR EXISTS(SELECT 1 FROM unnest(i.indclass::oid[]) k JOIN pg_opclass o ON o.oid=k WHERE o.opcname='bpchar_ops' OR o.opcname IN ('gist_trgm_ops','gist_float4_ops','gist_float8_ops','ltree_ops')))`,
        admin,
      ),
    )
    for (const name of indexes)
      await psql(context, `REINDEX INDEX CONCURRENTLY ${name}`, admin)
  },
  // Quoted only where needed, which pg_dump then takes as the exact name.
  items: async (context) =>
    JSON.parse(
      await psql(
        context,
        `SELECT COALESCE(json_agg(json_build_object('name',format('%I.%I',n.nspname,c.relname),'bytes',pg_total_relation_size(c.oid)) ORDER BY n.nspname,c.relname),'[]')
         FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
         WHERE c.relkind IN ('r','p') AND NOT c.relispartition AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_'
           AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.objid=c.oid AND d.deptype='e')`,
      ),
    ),
  size: async (context) =>
    Number(await psql(context, 'SELECT pg_database_size(current_database())')),
  async dump(context, path, items) {
    await context.exec(
      [
        'pg_dump',
        '--username=kloud',
        '--dbname=app',
        '--format=custom',
        '--no-owner',
        '--no-acl',
        ...(items ?? []).map((name) => `--table=${name}`),
      ],
      { env: pgEnv(context, false), output: path },
    )
  },
  async inspect(context, path) {
    if ((await start(path, 5)).toString() !== 'PGDMP')
      throw new Error(
        'Use a backup in the custom format of PostgreSQL, made with pg_dump --format=custom',
      )
    const list = await context.exec(['pg_restore', '--list'], { input: path })
    const versions = archiveVersions(list)
    return {
      engine: 'postgres',
      // A newer pg_dump also writes a newer file.
      version:
        Number.parseInt(versions.dumpClientVersion) >
        Number.parseInt(versions.sourceVersion)
          ? versions.dumpClientVersion
          : versions.sourceVersion,
      extensions: versions.extensions,
      items: [...list.matchAll(/^\d+; \d+ \d+ TABLE (\S+) (.+) \S+\r?$/gm)].map(
        (match) => `${match[1]}.${match[2]}`,
      ),
    }
  },
  async restore(context, path, { all, contents }) {
    const remote = `/tmp/kloud-restore-${context.id}.dump`
    const fresh = `app_${context.id.replaceAll('-', '')}`
    const admin = { admin: true, database: 'postgres' }
    await context.copy(path, remote)
    const load = (database: string, ...more: string[]) =>
      context.exec(
        [
          'pg_restore',
          '--username=kloud',
          `--dbname=${database}`,
          '--no-owner',
          '--no-acl',
          '--exit-on-error',
          '--single-transaction',
          ...more,
          remote,
        ],
        { env: pgEnv(context, false) },
      )
    try {
      if (!all) {
        await extensions(context, 'app', contents.extensions ?? [])
        await load('app', '--clean', '--if-exists')
        return
      }
      // Filled beside the old one, which is only replaced when all of it worked.
      await psql(
        context,
        `CREATE DATABASE ${fresh} OWNER kloud TEMPLATE template0`,
        admin,
      )
      try {
        await extensions(context, fresh, contents.extensions ?? [])
        await load(fresh)
        await psql(context, `ALTER DATABASE app ALLOW_CONNECTIONS false`, admin)
        await psql(
          context,
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='app'`,
          admin,
        )
        await psql(context, `ALTER DATABASE app RENAME TO ${fresh}_old`, admin)
        await psql(context, `ALTER DATABASE ${fresh} RENAME TO app`, admin)
        await psql(context, `DROP DATABASE ${fresh}_old WITH (FORCE)`, admin)
      } catch (error) {
        const names = lines(
          await psql(context, 'SELECT datname FROM pg_database', admin),
        )
        if (!names.includes('app') && names.includes(`${fresh}_old`))
          await psql(
            context,
            `ALTER DATABASE ${fresh}_old RENAME TO app`,
            admin,
          )
        await psql(context, `ALTER DATABASE app ALLOW_CONNECTIONS true`, admin)
        await psql(
          context,
          `DROP DATABASE IF EXISTS ${fresh} WITH (FORCE)`,
          admin,
        )
        throw error
      }
    } finally {
      await context.exec(['rm', '-f', remote]).catch(() => {})
    }
  },
}

// --- MySQL and MariaDB

const sqlHead = async (path: string) => {
  const head: string[] = []
  const databases = new Set<string>()
  const items = new Set<string>()
  let complete = false
  const file = createReadStream(path)
  const text = (await zipped(path)) ? file.pipe(createGunzip()) : file
  if (text !== file) file.on('error', (error) => text.destroy(error))
  for await (const line of createInterface({
    input: text,
    crlfDelay: Infinity,
  })) {
    if (head.length < 40) head.push(line.slice(0, 400))
    if (line.startsWith('INSERT')) continue
    const table = /^CREATE TABLE (?:IF NOT EXISTS )?`((?:[^`]|``)+)`/.exec(line)
    if (table) items.add(table[1]!.replaceAll('``', '`'))
    const use = /^USE `((?:[^`]|``)+)`/.exec(line)
    if (use) databases.add(use[1]!)
    if (line.startsWith('-- Dump completed')) complete = true
  }
  return { head: head.join('\n'), items: [...items], databases, complete }
}
function sql(
  engine: 'mysql' | 'mariadb',
  tools: { client: string; dump: string; safe: string },
): Driver {
  const env = (context: Context, admin: boolean) => ({
    MYSQL_PWD: admin
      ? context.credentials.adminPassword
      : context.credentials.password,
  })
  const query = (context: Context, text: string, database = true) =>
    context.exec(
      [
        tools.client,
        '--user=root',
        '--batch',
        '--raw',
        '--skip-column-names',
        ...(database ? ['--database=app'] : []),
        `--execute=${text}`,
      ],
      { env: env(context, true) },
    )
  const label = databaseEngines[engine].label
  const prefix = engine === 'mysql' ? 'MYSQL' : 'MARIADB'
  return {
    env: (credentials) => [
      `${prefix}_ROOT_PASSWORD=${credentials.adminPassword}`,
      `${prefix}_DATABASE=app`,
      `${prefix}_USER=kloud`,
      `${prefix}_PASSWORD=${credentials.password}`,
    ],
    // Without a second server there is nobody to read the binary log.
    command: [engine === 'mysql' ? 'mysqld' : 'mariadbd', '--skip-log-bin'],
    data: '/var/lib/mysql',
    // The first start uses a temporary server that only listens on a socket.
    health: `${tools.client === 'mysql' ? 'mysqladmin' : 'mariadb-admin'} ping --host=127.0.0.1 --silent`,
    atomic: false,
    items: async (context) =>
      JSON.parse(
        (
          await query(
            context,
            `SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT('name',table_name,'bytes',COALESCE(data_length,0)+COALESCE(index_length,0))),'[]') FROM information_schema.tables WHERE table_schema='app' AND table_type='BASE TABLE'`,
          )
        ).trim(),
      ).sort((a: Item, b: Item) => a.name.localeCompare(b.name)),
    size: async (context) =>
      Number(
        await query(
          context,
          `SELECT COALESCE(SUM(data_length+index_length),0) FROM information_schema.tables WHERE table_schema='app'`,
        ),
      ),
    async dump(context, path, items) {
      const plain = `${path}.sql`
      await context.exec(
        [
          tools.dump,
          '--user=root',
          '--single-transaction',
          '--quick',
          '--hex-blob',
          '--triggers',
          '--default-character-set=utf8mb4',
          ...(engine === 'mysql'
            ? ['--no-tablespaces', '--set-gtid-purged=OFF']
            : []),
          ...(items ? [] : ['--routines', '--events']),
          'app',
          ...(items ?? []),
        ],
        { env: env(context, true), output: plain },
      )
      if (!(await sqlHead(plain)).complete)
        throw new Error(`${label} stopped before the backup was complete`)
      await pipeline(
        createReadStream(plain),
        createGzip(),
        createWriteStream(path, { flags: 'wx', mode: 0o600 }),
      )
    },
    async inspect(_context, path) {
      let file: Awaited<ReturnType<typeof sqlHead>>
      try {
        file = await sqlHead(path)
      } catch {
        throw unreadable(`${label} backup`)
      }
      const made = /^(?:\/\*.*\*\/\s*)?-- (MySQL|MariaDB) dump/m.exec(file.head)
      const version = /Server version:?\s+([\d.]+)(-MariaDB)?/i.exec(file.head)
      if (!made && !version && !file.items.length)
        throw unreadable(`${label} backup`)
      if (made && !file.complete)
        throw new Error('This backup is incomplete: its end is missing')
      if (file.databases.size > 1)
        throw new Error(
          'This file holds more than one database. Export only the one you need.',
        )
      return {
        engine:
          made?.[1] === 'MariaDB' || version?.[2]
            ? 'mariadb'
            : made || version
              ? 'mysql'
              : engine,
        version: version?.[1] ?? null,
        items: file.items,
      }
    },
    async restore(context, path, { all }) {
      if (all)
        await query(
          context,
          'DROP DATABASE IF EXISTS app; CREATE DATABASE app',
          false,
        )
      // As kloud, so a file cannot reach anything besides this database. The
      // data itself is left alone: only the lines around it are adjusted.
      const script = `${(await zipped(path)) ? 'gzip -dc' : 'cat'} | LC_ALL=C sed -E ${quote(
        '/^(\\/\\*!|CREATE )/s/DEFINER ?= ?`[^`]*`@`[^`]*`//;/^USE `/d;/^CREATE DATABASE /d',
      )} | ${tools.client} --user=kloud --database=app --default-character-set=utf8mb4 ${tools.safe}`
      await context.exec(['bash', '-o', 'pipefail', '-c', script], {
        env: env(context, false),
        input: path,
      })
    },
  }
}

// --- MongoDB

const mongo = (context: Context, script: string) =>
  context.exec(
    [
      'mongosh',
      '--quiet',
      '--nodb',
      '--eval',
      `const root=connect('mongodb://127.0.0.1/admin');root.auth('admin',process.env.KLOUD_ADMIN);const app=root.getSiblingDB('app');${script}`,
    ],
    {
      env: {
        KLOUD_ADMIN: context.credentials.adminPassword,
        KLOUD_PASSWORD: context.credentials.password,
      },
    },
  )
/** The tools take a password from a file, here one that never exists on disk. */
const mongoTool = (
  context: Context,
  command: string,
  admin: boolean,
  options: ExecOptions = {},
) =>
  context.exec(
    [
      'bash',
      '-c',
      `${command} --config=<(echo "password: $KLOUD_PASSWORD") ${admin ? '--username=admin --authenticationDatabase=admin' : '--username=kloud --authenticationDatabase=app'}`,
    ],
    {
      ...options,
      env: {
        KLOUD_PASSWORD: admin
          ? context.credentials.adminPassword
          : context.credentials.password,
      },
    },
  )
/** Reads the list at the start of an archive: length-prefixed BSON documents. */
async function mongoHead(path: string) {
  const file = createReadStream(path)
  const data = (await zipped(path)) ? file.pipe(createGunzip()) : file
  if (data !== file) file.on('error', (error) => data.destroy(error))
  let bytes = Buffer.alloc(0)
  const documents: Record<string, string>[] = []
  const parse = (document: Buffer) => {
    const fields: Record<string, string> = {}
    let at = 4
    while (at < document.length - 1) {
      const type = document[at]!
      const end = document.indexOf(0, at + 1)
      const name = document.toString('utf8', at + 1, end)
      at = end + 1
      if (type === 2) {
        const length = document.readInt32LE(at)
        fields[name] = document.toString('utf8', at + 4, at + 3 + length)
        at += 4 + length
      } else if (type === 16) at += 4
      else if (type === 18 || type === 1) at += 8
      else if (type === 8) at += 1
      else break
    }
    return fields
  }
  try {
    for await (const chunk of data) {
      bytes = Buffer.concat([bytes, chunk as Buffer])
      if (bytes.length >= 4 && bytes.readUInt32LE(0) !== 0x8199e26d) return null
      let at = 4
      documents.length = 0
      while (bytes.length >= at + 4) {
        const length = bytes.readInt32LE(at)
        // The list ends with a marker instead of a length.
        if (length === -1) return documents
        if (length < 5) return null
        if (bytes.length < at + length) break
        documents.push(parse(bytes.subarray(at, at + length)))
        at += length
      }
      if (bytes.length > 64 * 1024 * 1024) return null
    }
  } catch {
    return null
  } finally {
    file.destroy()
  }
  return null
}
const mongodb: Driver = {
  env: (credentials) => [
    'MONGO_INITDB_ROOT_USERNAME=admin',
    `MONGO_INITDB_ROOT_PASSWORD=${credentials.adminPassword}`,
  ],
  data: '/data/db',
  // The first start uses a temporary server that only this container reaches.
  health: `bash -c 'exec 3<>/dev/tcp/$HOSTNAME/27017'`,
  atomic: false,
  prepare: (context) =>
    mongo(
      context,
      `app.createUser({user:'kloud',pwd:process.env.KLOUD_PASSWORD,roles:[{role:'readWrite',db:'app'},{role:'dbAdmin',db:'app'}]});`,
    ),
  items: async (context) =>
    JSON.parse(
      lines(
        await mongo(
          context,
          `print(JSON.stringify(app.getCollectionInfos().filter(c=>c.type!=='view'&&!c.name.startsWith('system.')).map(c=>{let bytes=0;try{bytes=Number(app.getCollection(c.name).stats().totalSize)||0}catch{}return{name:c.name,bytes}}).sort((a,b)=>a.name<b.name?-1:1)))`,
        ),
      ).at(-1)!,
    ),
  size: async (context) =>
    Number(
      lines(await mongo(context, 'print(Number(app.stats().dataSize)||0)')).at(
        -1,
      ),
    ),
  async dump(context, path, items) {
    // The tool takes one collection or leaves out many, so the rest is left out.
    let skip: string[] = []
    if (items) {
      const names: string[] = JSON.parse(
        lines(
          await mongo(
            context,
            'print(JSON.stringify(app.getCollectionInfos().map(c=>c.name)))',
          ),
        ).at(-1)!,
      )
      skip = names.filter(
        (name) => !items.includes(name) && !name.startsWith('system.'),
      )
    }
    await mongoTool(
      context,
      `mongodump --quiet --db=app --archive --gzip ${skip.map((name) => `--excludeCollection=${quote(name)}`).join(' ')}`,
      true,
      { output: path },
    )
  },
  async inspect(_context, path) {
    const head = await mongoHead(path)
    if (!head)
      throw new Error(
        'This file is not a MongoDB backup, or it is damaged. Use one made with mongodump --archive.',
      )
    const [about, ...collections] = head
    const databases = new Set(
      collections
        .map((item) => item.db!)
        .filter((name) => name && !['admin', 'config'].includes(name)),
    )
    if (databases.size > 1)
      throw new Error(
        'This file holds more than one database. Export only the one you need with mongodump --db.',
      )
    const database = [...databases][0] ?? 'app'
    return {
      engine: 'mongodb',
      version: about?.server_version ?? null,
      database,
      items: [
        ...new Set(
          collections
            .filter((item) => item.db === database)
            .map((item) => item.collection!),
        ),
      ].filter((name) => name && !name.startsWith('system.')),
    }
  },
  async restore(context, path, { all, contents }) {
    if (all) await mongo(context, 'app.dropDatabase()')
    const from = contents.database ?? 'app'
    await mongoTool(
      context,
      `mongorestore --quiet --drop --stopOnError --archive ${(await zipped(path)) ? '--gzip' : ''} --nsInclude=${quote(`${from}.*`)} --nsFrom=${quote(`${from}.*`)} --nsTo='app.*'`,
      false,
      { input: path },
    )
  },
}

// --- ClickHouse

const click = (context: Context, query: string) =>
  context.exec(['clickhouse-client', '--user=admin', `--query=${query}`], {
    env: { CLICKHOUSE_PASSWORD: context.credentials.adminPassword },
  })
const clickName = (name: string) =>
  `\`${name.replaceAll('\\', '\\\\').replaceAll('`', '\\`')}\``
export const clickhouseFolder = '/etc/clickhouse-server/config.d'
// Always all of them, so that going back never has to remove a file.
const clickhouseFiles = {
  'kloud.yaml': '{}\n',
  'kloud-custom.yaml': '{}\n',
  'kloud-custom.xml': '<clickhouse></clickhouse>\n',
}
export type ClickhouseFiles = Record<keyof typeof clickhouseFiles, string>
export const emptyClickhouse: ClickhouseFiles = clickhouseFiles
export function clickhouseConfig(settings: ClickhouseSettings) {
  const text = [
    'logger:',
    ...(settings.level ? [`  level: ${settings.level}`] : []),
    // Ten files of a gigabyte each is what it does by itself.
    '  size: 100M',
    '  count: 3',
  ]
  for (const group of ['queries', 'server'] as const) {
    const keep = settings[group]
    if (keep === 'default') continue
    for (const table of clickhouseLogs[group])
      text.push(
        `${table}:`,
        keep === 'off'
          ? "  '@remove': '1'"
          : table === 'opentelemetry_span_log'
            ? // It comes with a definition of its own, where the days belong.
              `  engine: 'ENGINE = MergeTree PARTITION BY toYYYYMM(finish_date) ORDER BY (finish_date, finish_time_us) TTL finish_date + INTERVAL ${Math.trunc(keep)} DAY DELETE'`
            : `  ttl: event_date + INTERVAL ${Math.trunc(keep)} DAY DELETE`,
      )
  }
  const numbers = {
    max_server_memory_usage:
      settings.memory_mb && settings.memory_mb * 1024 * 1024,
    max_connections: settings.connections,
    max_concurrent_queries: settings.concurrent,
  }
  for (const [name, value] of Object.entries(numbers))
    if (value) text.push(`${name}: ${Math.trunc(value)}`)
  const custom = settings.custom.trim()
  const xml = custom.startsWith('<')
  return {
    'kloud.yaml': text.join('\n') + '\n',
    'kloud-custom.yaml':
      custom && !xml ? custom + '\n' : clickhouseFiles['kloud-custom.yaml'],
    'kloud-custom.xml':
      custom && xml ? custom + '\n' : clickhouseFiles['kloud-custom.xml'],
  } satisfies ClickhouseFiles
}
/** Its own logs, also those it put aside after their settings changed. */
async function clickhouseLogTables(context: Context) {
  const rows = lines(
    await click(
      context,
      "SELECT name,toFloat64(ifNull(total_bytes,0)) AS bytes FROM system.tables WHERE database='system' AND engine LIKE '%MergeTree' FORMAT JSONEachRow",
    ),
  ).map((line) => JSON.parse(line) as Item)
  return (['queries', 'server'] as const).map((group) => ({
    group,
    tables: rows.flatMap(({ name, bytes }) => {
      const [, base, old] = /^(.*?)(_\d+)?$/.exec(name)!
      return clickhouseLogs[group].includes(base!)
        ? [{ name, bytes, old: !!old }]
        : []
    }),
  }))
}
export async function clickhouseLogSizes(context: Context) {
  return Object.fromEntries(
    (await clickhouseLogTables(context)).map(({ group, tables }) => [
      group,
      tables.reduce((sum, table) => sum + table.bytes, 0),
    ]),
  )
}
export async function clearClickhouseLogs(
  context: Context,
  group: 'queries' | 'server',
) {
  await click(context, 'SYSTEM FLUSH LOGS').catch(() => undefined)
  const found = (await clickhouseLogTables(context)).find(
    (item) => item.group === group,
  )
  for (const { name, old } of found?.tables ?? [])
    await click(
      context,
      old
        ? `DROP TABLE IF EXISTS system.${clickName(name)} SYNC SETTINGS max_table_size_to_drop=0`
        : `TRUNCATE TABLE IF EXISTS system.${clickName(name)} SETTINGS max_table_size_to_drop=0`,
    )
}
export const clickhouseAnswers = (context: Context) =>
  click(context, 'SELECT 1').then(
    () => true,
    () => false,
  )
const clickFolder = '/var/lib/clickhouse/backups'
const clickhouse: Driver = {
  env: (credentials) => [
    'CLICKHOUSE_USER=admin',
    `CLICKHOUSE_PASSWORD=${credentials.adminPassword}`,
    'CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT=1',
  ],
  data: '/var/lib/clickhouse',
  health: 'wget -q -O /dev/null http://127.0.0.1:8123/ping',
  atomic: false,
  async prepare(context) {
    await click(context, 'CREATE DATABASE app')
    await click(
      context,
      `CREATE USER kloud IDENTIFIED BY '${context.credentials.password}' DEFAULT DATABASE app`,
    )
    await click(context, 'GRANT ALL ON app.* TO kloud')
  },
  items: async (context) =>
    lines(
      await click(
        context,
        `SELECT name,toFloat64(ifNull(total_bytes,0)) AS bytes FROM system.tables WHERE database='app' AND name NOT LIKE '.inner%' ORDER BY name FORMAT JSONEachRow`,
      ),
    ).map((line) => JSON.parse(line)),
  size: async (context) =>
    Number(
      await click(
        context,
        `SELECT toFloat64(sum(ifNull(total_bytes,0))) FROM system.tables WHERE database='app'`,
      ),
    ),
  async dump(context, path, items) {
    const name = `kloud-${context.id}.zip`
    try {
      await click(
        context,
        `BACKUP ${items ? items.map((item) => `TABLE app.${clickName(item)}`).join(', ') : 'DATABASE app'} TO File('${name}') FORMAT Null`,
      )
      await context.exec(['cat', `${clickFolder}/${name}`], { output: path })
    } finally {
      await context.exec(['rm', '-f', `${clickFolder}/${name}`]).catch(() => {})
    }
  },
  async inspect(context, path) {
    if ((await start(path, 2)).toString() !== 'PK')
      throw new Error(
        'This file is not a ClickHouse backup. Use a ZIP file made with BACKUP.',
      )
    const remote = `/tmp/kloud-inspect-${context.id}.zip`
    await context.copy(path, remote)
    try {
      const list = await context
        .exec(['unzip', '-l', remote])
        .catch(() => Promise.reject(unreadable('ClickHouse backup')))
      const found = [
        ...list.matchAll(/\s{2}metadata\/([^/\s]+)\/([^/\s]+)\.sql\r?$/gm),
      ].map((match) => match.slice(1).map(decodeURIComponent))
      const whole = [
        ...list.matchAll(/\s{2}metadata\/([^/\s]+)\.sql\r?$/gm),
      ].map((match) => decodeURIComponent(match[1]!))
      const databases = new Set([...found.map((item) => item[0]!), ...whole])
      if (!databases.size || !/\s\.backup\r?$/m.test(list))
        throw unreadable('ClickHouse backup')
      if (databases.size > 1)
        throw new Error(
          'This file holds more than one database. Back up only the one you need.',
        )
      return {
        engine: 'clickhouse',
        version: null,
        database: [...databases][0]!,
        items: found
          .map((item) => item[1]!)
          .filter((name) => !name.startsWith('.inner'))
          .sort(),
      }
    } finally {
      await context.exec(['rm', '-f', remote]).catch(() => {})
    }
  },
  async restore(context, path, { all, contents }) {
    const name = `kloud-${context.id}.zip`
    const from = contents.database ?? 'app'
    const wanted = contents.items ?? []
    await context.exec(['mkdir', '-p', clickFolder])
    await context.copy(path, `${clickFolder}/${name}`)
    await context.exec(['chown', '-R', 'clickhouse:clickhouse', clickFolder])
    try {
      const now = lines(
        await click(
          context,
          `SELECT name FROM system.tables WHERE database='app' AND name NOT LIKE '.inner%' ORDER BY engine IN ('View','MaterializedView') DESC FORMAT JSONEachRow`,
        ),
      ).map((line) => JSON.parse(line).name as string)
      for (const item of now)
        if (all || wanted.includes(item))
          await click(
            context,
            `DROP TABLE IF EXISTS app.${clickName(item)} SYNC SETTINGS check_table_dependencies=0, max_table_size_to_drop=0`,
          )
      if (wanted.length)
        await click(
          context,
          `RESTORE ${wanted.map((item) => `TABLE ${clickName(from)}.${clickName(item)} AS app.${clickName(item)}`).join(', ')} FROM File('${name}') FORMAT Null`,
        )
    } finally {
      await context.exec(['rm', '-f', `${clickFolder}/${name}`]).catch(() => {})
    }
  },
}

// --- libSQL

const libsqlMark = '/var/lib/sqld/data/.kloud-restore'
const libsqlScript = `#!/bin/bash
# Made by Kloud. During a restore nothing else can reach the server, and only
# until it starts the next time.
if rm ${libsqlMark} 2>/dev/null; then
  exec timeout 24h /bin/sqld --db-path /var/lib/sqld/data --http-listen-addr 127.0.0.1:8081
fi
exec /bin/sqld --db-path /var/lib/sqld/data --http-listen-addr 0.0.0.0:8080
`
// The image has no program that talks HTTP. Each line on its input is the list
// of requests for one call, and all of them belong to one connection.
const libsqlCalls = String.raw`use strict; use IO::Socket::INET; $|=1; my $baton='null';
while(my $list=<STDIN>){ chomp $list; my $body='{"baton":'.$baton.',"requests":'.$list.'}';
my $s=IO::Socket::INET->new(PeerAddr=>'127.0.0.1',PeerPort=>$ARGV[0]) or die "libSQL does not answer\n";
binmode $s; print $s "POST /v2/pipeline HTTP/1.0\r\nHost: localhost\r\nAuthorization: Bearer $ENV{LIBSQL_TOKEN}\r\nContent-Type: application/json\r\nContent-Length: ".length($body)."\r\n\r\n".$body;
local $/; my $answer=<$s>; my ($top,$text)=split /\r\n\r\n/,$answer,2;
die "libSQL answered: ".substr($text||$top,0,500)."\n" unless $top=~m{^HTTP/1.. 200};
die "$1\n" if $text=~/"type":"error","error":\{"message":"((?:[^"\\]|\\.)*)"/;
$baton=$text=~/"baton":("[^"]*")/?$1:'null'; print $text if $ARGV[1]; }`
const libsqlDump = String.raw`use strict; use IO::Socket::INET; binmode STDOUT;
my $s=IO::Socket::INET->new(PeerAddr=>'127.0.0.1',PeerPort=>8080) or die "libSQL does not answer\n"; binmode $s;
print $s "GET /dump HTTP/1.0\r\nHost: localhost\r\nAuthorization: Bearer $ENV{LIBSQL_TOKEN}\r\n\r\n";
my $first=<$s>; die "libSQL answered: $first" unless $first=~m{^HTTP/1.. 200}; while(<$s>){ last if /^\r\n$/ } my $part; while(read $s,$part,65536){ print $part }`
const libsqlEnv = (context: Context) => ({
  LIBSQL_TOKEN: libsqlToken(context.credentials.password),
})
/** Runs each statement and prints the answers, for a `LIBSQL_TOKEN`. */
export const libsqlCommand = (statements: string[], port = 8080) => [
  'bash',
  '-c',
  'printf "%s\\n" "$2" | perl -e "$0" "$1" 1',
  libsqlCalls,
  String(port),
  JSON.stringify([
    ...statements.map((sql) => ({ type: 'execute', stmt: { sql } })),
    { type: 'close' },
  ]),
]
async function libsqlQuery(context: Context, sql: string, port = 8080) {
  const answer = JSON.parse(
    await context.exec(libsqlCommand([sql], port), {
      env: libsqlEnv(context),
    }),
  )
  return answer.results[0].response.result.rows.map(
    (row: { value?: string | number }[]) => row.map((cell) => cell.value),
  ) as (string | number | undefined)[][]
}
async function libsqlSchema(context: Context, port = 8080) {
  const rows = await libsqlQuery(
    context,
    `SELECT CASE WHEN sql LIKE 'CREATE VIRTUAL%' THEN 'virtual' ELSE type END,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\'`,
    port,
  )
  return rows.map(([kind, name, sql]) => ({
    kind: String(kind),
    name: String(name),
    sql: String(sql ?? ''),
  }))
}
const libsql: Driver = {
  env: (credentials) => [
    'SQLD_NODE=standalone',
    'SQLD_DB_PATH=/var/lib/sqld/data',
    `SQLD_AUTH_JWT_KEY=${libsqlPublicKey(credentials.password)}`,
  ],
  command: ['bash', '/etc/kloud-libsql.sh'],
  settings: { path: '/etc/kloud-libsql.sh', text: () => libsqlScript },
  data: '/var/lib/sqld',
  health: `bash -c 'exec 3<>/dev/tcp/127.0.0.1/8080'`,
  ready: (context) =>
    libsqlQuery(context, 'SELECT 1').then(
      () => true,
      () => false,
    ),
  atomic: true,
  async items(context) {
    const found = await libsqlSchema(context)
    const { skip, owner } = belongings(found)
    const sizes = new Map<string, number>()
    for (const [name, bytes] of await libsqlQuery(
      context,
      'SELECT s.tbl_name,sum(d.pgsize) FROM dbstat d JOIN sqlite_schema s ON s.name=d.name WHERE d.aggregate=1 GROUP BY 1',
    )) {
      if (skip(String(name))) continue
      const table = owner(String(name)) ?? String(name)
      sizes.set(table, (sizes.get(table) ?? 0) + Number(bytes))
    }
    return tablesOf(found)
      .sort((a, b) => a.localeCompare(b))
      .map((name) => ({ name, bytes: sizes.get(name) ?? 0 }))
  },
  size: async (context) =>
    Number(
      (
        await libsqlQuery(
          context,
          'SELECT page_count*page_size FROM pragma_page_count,pragma_page_size',
        )
      )[0]![0],
    ),
  async dump(context, path, items) {
    const whole = `${path}.sql`
    await context.exec(['perl', '-e', libsqlDump], {
      env: libsqlEnv(context),
      output: whole,
    })
    // Also finds out whether it is complete.
    const found = await outline(whole)
    const { owner } = belongings(found)
    const text = items
      ? (async function* () {
          yield 'PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\n'
          for await (const { kind, table, sql } of readStatements(whole)) {
            const sequence =
              table === 'sqlite_sequence' &&
              /VALUES\s*\(\s*'((?:[^']|'')*)'/i.exec(sql)?.[1]
            const of = sequence
              ? sequence.replaceAll("''", "'")
              : (owner(table) ?? table)
            if (kind !== 'view' && items.includes(of)) yield `${sql};\n`
          }
          yield 'COMMIT;\n'
        })()
      : createReadStream(whole)
    await pipeline(
      text,
      createGzip(),
      createWriteStream(path, { flags: 'wx', mode: 0o600 }),
    )
  },
  async inspect(_context, path) {
    const top = (await start(path, 400)).toString('latin1')
    if (/-- (?:MySQL|MariaDB|PostgreSQL)\b|^PGDMP/.test(top))
      throw new Error('This backup comes from another type of database')
    const found = await outline(path).catch((error: Error) => {
      throw /^(?:This|A single)/.test(error.message)
        ? error
        : unreadable('libSQL or SQLite backup')
    })
    if (!found.length && (await start(path, 1)).length === 0)
      throw unreadable('libSQL or SQLite backup')
    return { engine: 'libsql', version: null, items: tablesOf(found) }
  },
  async restore(context, path, { all, contents }) {
    const load = `${path}.calls`
    const sequence = (sql: string) => ({ type: 'sequence', sql })
    const line = (requests: unknown[]) => JSON.stringify(requests) + '\n'
    await context.exec(['gosu', 'sqld', 'touch', libsqlMark])
    await context.act('stop')
    await context.act('start')
    try {
      const deadline = Date.now() + 120000
      let now: Awaited<ReturnType<typeof libsqlSchema>> | undefined
      while (!now)
        now = await libsqlSchema(context, 8081).catch(async (error) => {
          if (Date.now() > deadline) throw error
          await delay(1000, undefined, { signal: context.signal })
          return undefined
        })
      const views = now.filter((item) => item.kind === 'view')
      const coming = await outline(path)
      const drop = [
        ...views
          .filter(
            ({ name }) =>
              all ||
              coming.some((item) => item.kind === 'view' && item.name === name),
          )
          .map(({ name }) => `DROP VIEW IF EXISTS ${quoteName(name)}`),
        ...tablesOf(now)
          .filter((name) => all || contents.items?.includes(name))
          .map((name) => `DROP TABLE IF EXISTS ${quoteName(name)}`),
      ]
      await pipeline(
        (async function* () {
          yield line([
            sequence('PRAGMA foreign_keys=OFF'),
            sequence('BEGIN IMMEDIATE'),
            ...drop.map(sequence),
          ])
          let part: string[] = []
          let length = 0
          for await (const sql of restoreStatements(path)) {
            part.push(sql)
            length += sql.length
            if (length < 1024 * 1024) continue
            yield line([sequence(part.join(';\n') + ';')])
            part = []
            length = 0
          }
          if (part.length) yield line([sequence(part.join(';\n') + ';')])
          yield line([sequence('COMMIT'), { type: 'close' }])
        })(),
        createWriteStream(load, { flags: 'wx', mode: 0o600 }),
      )
      await context.exec(['perl', '-e', libsqlCalls, '8081'], {
        env: libsqlEnv(context),
        input: load,
      })
    } finally {
      await context.act('stop')
      await context.act('start')
    }
    const deadline = Date.now() + 120000
    while (!(await libsql.ready!(context))) {
      if (Date.now() > deadline) throw new Error('libSQL did not start again')
      await delay(500, undefined, { signal: context.signal })
    }
  },
}

// --- Redis, Valkey and KeyDB

export async function keyValueHead(path: string): Promise<Contents> {
  const head = (await start(path, 400)).toString('latin1')
  const match = /^(REDIS|VALKEY)(\d{3,4})/.exec(head)
  if (!match)
    throw new Error(
      'This file is not a backup of Redis, Valkey or KeyDB. Use an RDB file, usually called dump.rdb.',
    )
  const native = match[1] === 'VALKEY'
  const valkey = /valkey-ver.([\d.]+)/s.exec(head)?.[1]
  const version = valkey ?? /redis-ver.([\d.]+)/s.exec(head)?.[1] ?? null
  return {
    engine:
      native || valkey
        ? 'valkey'
        : /^6\.3\./.test(version ?? '')
          ? 'keydb'
          : 'redis',
    version,
    format: Number(match[2]),
    native,
    items: null,
  }
}
function keyValue(engine: 'redis' | 'valkey' | 'keydb'): Driver {
  const ask = (context: Context, ...command: string[]) =>
    context.exec([`${engine}-cli`, '--no-auth-warning', ...command], {
      env: { REDISCLI_AUTH: context.credentials.password },
    })
  const ready = async (context: Context) =>
    (await ask(context, 'PING').catch(() => '')).trim() === 'PONG'
  return {
    env: () => [],
    command: [`${engine}-server`, '/etc/kloud.conf'],
    settings: {
      path: '/etc/kloud.conf',
      text: (credentials, memory) =>
        [
          `requirepass ${credentials.password}`,
          'dir /data',
          'save 300 1 60 100',
          // Refuses new data instead of being stopped by the memory limit.
          ...(memory ? [`maxmemory ${Math.floor(memory * 0.75)}mb`] : []),
          '',
        ].join('\n'),
    },
    data: '/data',
    health: `${engine}-cli ping | grep -qE 'PONG|NOAUTH'`,
    ready,
    atomic: false,
    size: async (context) =>
      Number(
        /used_memory:(\d+)/.exec(await ask(context, 'INFO', 'memory'))?.[1] ??
          0,
      ),
    async dump(context, path) {
      const remote = `/tmp/kloud-${context.id}.rdb`
      try {
        await ask(context, '--rdb', remote)
        await context.exec(['cat', remote], { output: path })
        await keyValueHead(path)
      } finally {
        await context.exec(['rm', '-f', remote]).catch(() => {})
      }
    },
    async inspect(context, path) {
      const contents = await keyValueHead(path)
      if (restoreProblem(engine, contents)) return contents
      const remote = `/tmp/kloud-inspect-${context.id}.rdb`
      await context.copy(path, remote)
      try {
        await context.exec([`${engine}-check-rdb`, remote])
      } catch {
        throw unreadable(`${databaseEngines[engine].label} backup`)
      } finally {
        await context.exec(['rm', '-f', remote]).catch(() => {})
      }
      return contents
    },
    async restore(context, path) {
      await context.act('stop')
      await context.copy(path, '/data/dump.rdb')
      await context.act('start')
      const deadline = Date.now() + 10 * 60 * 1000
      while (Date.now() < deadline) {
        context.signal.throwIfAborted()
        if (await ready(context)) return
        if (await context.running()) {
          await delay(1000, undefined, { signal: context.signal })
          continue
        }
        const log = await context.logs().catch(() => '')
        const reason = /(Can't handle RDB[^\n]*|Fatal error[^\n]*)/.exec(
          log,
        )?.[1]
        throw new Error(
          `${databaseEngines[engine].label} could not read this file${reason ? `: ${reason.trim()}` : ''}`,
        )
      }
      throw new Error(`${databaseEngines[engine].label} did not start again`)
    },
  }
}

export const drivers: Record<DatabaseEngine, Driver> = {
  postgres,
  mysql: sql('mysql', {
    client: 'mysql',
    dump: 'mysqldump',
    safe: '--skip-system-command',
  }),
  mariadb: sql('mariadb', {
    client: 'mariadb',
    dump: 'mariadb-dump',
    safe: '--sandbox',
  }),
  mongodb,
  clickhouse,
  libsql,
  redis: keyValue('redis'),
  valkey: keyValue('valkey'),
  keydb: keyValue('keydb'),
}
/** What Kloud writes into containers, which is not part of their image. */
export const settingFiles = [
  ...new Set(
    Object.values(drivers).flatMap((driver) =>
      driver.settings ? [driver.settings.path] : [],
    ),
  ),
  ...Object.keys(emptyClickhouse).map((name) => `${clickhouseFolder}/${name}`),
]
