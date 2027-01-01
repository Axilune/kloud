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
