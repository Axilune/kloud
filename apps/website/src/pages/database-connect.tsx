import type { DatabaseEngine } from '@kloud/protocol/databases'

export interface Credentials {
  engine: DatabaseEngine
  username: string
  database: string
  password: string
  /** What libSQL takes in place of a username and password. */
  token?: string
  hostname: string
  port: number
  network?: string
  public?: { hostname: string; port: number; open?: boolean } | null
}
/** What an app needs to connect, from its own server or from the internet. */
export function connectionString(
  value: Credentials,
  from: 'apps' | 'internet' = 'apps',
) {
  const place = from === 'internet' && value.public ? value.public : value
  const user = `${encodeURIComponent(value.username)}:${encodeURIComponent(value.password)}`
  const at = `${user}@${place.hostname}:${place.port}`
  const database = encodeURIComponent(value.database)
  switch (value.engine) {
    case 'mysql':
    case 'mariadb':
      return `mysql://${at}/${database}`
    case 'mongodb':
      return `mongodb://${at}/${database}`
    // Programs take the token apart from the address.
    case 'libsql':
      return `http://${place.hostname}:${place.port}`
    case 'clickhouse':
      return `http://${at}/?database=${database}`
    // Programs know this scheme for all three.
    case 'redis':
    case 'valkey':
    case 'keydb':
      return `redis://${at}`
    default:
      return `postgres://${at}/${database}`
  }
}
