/** The databases that Kloud can run. Every one can be backed up and restored. */
export const databaseEngines = {
  postgres: {
    label: 'PostgreSQL',
    version: '18.7',
    image: 'postgres:18.7-alpine',
    port: 5432,
    items: 'tables',
    extension: 'dump',
    accept: '.dump,.dmp,.backup',
    memory_mb: 512,
  },
  mysql: {
    label: 'MySQL',
    version: '8.4.13',
    image: 'mysql:8.4.13',
    port: 3306,
    items: 'tables',
    extension: 'sql.gz',
    accept: '.sql,.gz',
    memory_mb: 1024,
  },
  mariadb: {
    label: 'MariaDB',
    version: '11.8.10',
    image: 'mariadb:11.8.10',
    port: 3306,
    items: 'tables',
    extension: 'sql.gz',
    accept: '.sql,.gz',
    memory_mb: 512,
  },
  mongodb: {
    label: 'MongoDB',
    version: '8.0.40',
    image: 'mongo:8.0.40',
    port: 27017,
    items: 'collections',
    extension: 'archive.gz',
    accept: '.gz,.archive',
    memory_mb: 1024,
  },
  clickhouse: {
    label: 'ClickHouse',
    version: '26.8.82.12',
    image: 'clickhouse/clickhouse-server:26.8.82.12-alpine',
    port: 8123,
    items: 'tables',
    extension: 'zip',
    accept: '.zip',
    memory_mb: 2048,
  },
  libsql: {
    label: 'libSQL',
    version: '0.24.33',
    image: 'ghcr.io/tursodatabase/libsql-server:v0.24.33',
    port: 8080,
    items: 'tables',
    extension: 'sql.gz',
    accept: '.sql,.gz,.db,.sqlite,.sqlite3',
    memory_mb: 256,
  },
  redis: {
    label: 'Redis',
    version: '8.12.2',
    image: 'redis:8.12.2-alpine',
    port: 6379,
    items: null,
    extension: 'rdb',
    accept: '.rdb',
    memory_mb: 256,
  },
  valkey: {
    label: 'Valkey',
    version: '9.2.2',
    image: 'valkey/valkey:9.2.2-alpine',
    port: 6379,
    items: null,
    extension: 'rdb',
    accept: '.rdb',
    memory_mb: 256,
  },
  keydb: {
    label: 'KeyDB',
    version: '6.3.4',
    // The only tag that covers both processors. Nothing newer exists.
    image:
      'eqalpha/keydb:latest@sha256:6537505c42355ca1f571276bddf83f5b750f760f07b2a185a676481791e388ac',
    port: 6379,
    items: null,
    extension: 'rdb',
    accept: '.rdb',
    memory_mb: 256,
  },
}
/**
 * The tables in which ClickHouse writes about itself. Most of them grow for
 * ever. `backup_log` and `crash_log` stay small and are always kept.
 */
export const clickhouseLogs = {
  queries: [
    'query_log',
    'query_thread_log',
    'query_views_log',
    'query_metric_log',
    'processors_profile_log',
  ],
  server: [
    'trace_log',
    'text_log',
    'metric_log',
    'asynchronous_metric_log',
    'part_log',
    'error_log',
    'background_schedule_pool_log',
    'asynchronous_insert_log',
    'blob_storage_log',
    'aggregated_zookeeper_log',
    'zookeeper_connection_log',
    'opentelemetry_span_log',
    'iceberg_metadata_log',
    'delta_lake_metadata_log',
    's3queue_log',
  ],
}
export const clickhouseDefaults = {
  queries: 'default',
  server: 'default',
  level: null,
  memory_mb: null,
  connections: null,
  concurrent: null,
  custom: '',
}
/**
 * Other versions of an engine, next to the one in the list above. A new
 * database can use those with `offer`. The rest only keep running until
 * someone updates them, so an old version must never be taken out of here.
 */
const otherVersions = {
  postgres: [
    { version: '19.0', image: 'postgres:19.0-alpine', offer: true },
    { version: '17.12', image: 'postgres:17.12-alpine', offer: true },
    { version: '17.6', image: 'postgres:17.6-alpine' },
  ],
}
const everyVersion = (engine) => {
  const { version, image } = databaseEngines[engine]
  return [{ version, image, offer: true }, ...(otherVersions[engine] ?? [])]
}
/** What a new database can run, the usual one first. */
export const offeredVersions = (engine) =>
  everyVersion(engine)
    .filter((item) => item.offer)
    .map((item) => item.version)
export const databaseImage = (engine, version) =>
  everyVersion(engine).find((item) => item.version === version)?.image ?? null
/** The newer version that reads the same files, or null when there is none. */
export function databaseUpdate(engine, version) {
  const now = numbers(version)
  const next = offeredVersions(engine).find((item) => {
    const to = numbers(item)
    return to[0] === now[0] && (engine === 'postgres' || to[1] === now[1])
  })
  if (!next) return null
  const to = numbers(next)
  const at = to.findIndex((part, index) => part !== (now[index] ?? 0))
  return at >= 0 && to[at] > (now[at] ?? 0) ? next : null
}
export const databaseEngineNames = Object.keys(databaseEngines)
/** Redis and the projects that started as copies of it. */
export const keyValueEngines = ['redis', 'valkey', 'keydb']

export const databaseContainer = (engine, id) => `kloud-${engine}-${id}`

// The newest file format each can read. Valkey went its own way after 11.
const keyValueFormats = { redis: 17, valkey: 11, keydb: 9 }
const numbers = (version) => version.split(/[^0-9]+/).map(Number)

/**
 * Why a backup cannot go into a database, or null when it can.
 * `format` is the number at the start of a Redis, Valkey or KeyDB file.
 */
export function restoreProblem(
  engine,
  backup,
  version = databaseEngines[engine].version,
) {
  const target = { ...databaseEngines[engine], version }
  const source = databaseEngines[backup.engine]
  if (!source) return 'Kloud does not know this type of backup'
  if (
    keyValueEngines.includes(engine) &&
    keyValueEngines.includes(backup.engine)
  ) {
    if (engine === backup.engine && !backup.format) return null
    const own = engine === 'valkey' && backup.native
    if (backup.native && engine !== 'valkey')
      return `This backup uses a file format that only Valkey can read, so ${target.label} cannot restore it`
    if (!own && backup.format > keyValueFormats[engine])
      return (
        `This backup comes from ${source.label} ${backup.version ?? ''}`.trim() +
        `, whose file format is too new for ${target.label} ${target.version}`
      )
    return null
  }
  if (backup.engine !== engine)
    return `This is a ${source.label} backup, and this database is ${target.label}`
  if (!backup.version) return null
  const from = numbers(backup.version)
  const to = numbers(target.version)
  // PostgreSQL changes its format once a year, the others more often.
  const newer =
    from[0] > to[0] ||
    (engine !== 'postgres' && from[0] === to[0] && (from[1] ?? 0) > to[1])
  return newer
    ? `This backup comes from ${source.label} ${backup.version}, which is newer than this database (${target.version})`
    : null
}
