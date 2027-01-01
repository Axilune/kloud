export type DatabaseEngine =
  | 'postgres'
  | 'mysql'
  | 'mariadb'
  | 'mongodb'
  | 'clickhouse'
  | 'redis'
  | 'valkey'
  | 'keydb'
export interface DatabaseEngineInfo {
  label: string
  version: string
  image: string
  port: number
  /** What can be backed up on its own, or null when it is all or nothing. */
  items: 'tables' | 'collections' | null
  extension: string
  accept: string
  memory_mb: number
}
export const databaseEngines: Record<DatabaseEngine, DatabaseEngineInfo>
export const clickhouseLogs: Record<'queries' | 'server', string[]>
/** As ClickHouse does it, not at all, or a number of days. */
export type KeepLogs = 'default' | 'off' | number
export interface ClickhouseSettings {
  queries: KeepLogs
  server: KeepLogs
  /** How much it writes to its log files. */
  level: 'warning' | 'information' | 'debug' | null
  memory_mb: number | null
  connections: number | null
  concurrent: number | null
  /** More configuration, as YAML or XML. */
  custom: string
}
export const clickhouseDefaults: ClickhouseSettings
export const databaseEngineNames: [DatabaseEngine, ...DatabaseEngine[]]
export const keyValueEngines: DatabaseEngine[]
export function databaseContainer(engine: string, id: string): string
export interface BackupOrigin {
  engine: string
  version?: string | null
  format?: number | null
  native?: boolean
}
export function restoreProblem(
  engine: DatabaseEngine,
  backup: BackupOrigin,
): string | null
