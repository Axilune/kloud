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

/** How common libraries take the address, by language. */
export function codeExamples(engine: DatabaseEngine): Record<string, string> {
  switch (engine) {
    case 'postgres':
      return {
        'Node.js': `import pg from 'pg'

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
})`,
        Python: `import os
import psycopg

connection = psycopg.connect(os.environ["DATABASE_URL"])`,
      }
    case 'mysql':
    case 'mariadb':
      return {
        'Node.js': `import mysql from 'mysql2/promise'

const pool = mysql.createPool(process.env.DATABASE_URL)`,
      }
    case 'mongodb':
      return {
        'Node.js': `import { MongoClient } from 'mongodb'

const client = new MongoClient(process.env.DATABASE_URL)`,
        Python: `import os
from pymongo import MongoClient

client = MongoClient(os.environ["DATABASE_URL"])`,
      }
    case 'redis':
    case 'valkey':
    case 'keydb':
      return {
        'Node.js': `import { createClient } from 'redis'

const client = createClient({ url: process.env.REDIS_URL })
await client.connect()`,
        Python: `import os
import redis

client = redis.from_url(os.environ["REDIS_URL"])`,
      }
    case 'libsql':
      return {
        'Node.js': `import { createClient } from '@libsql/client'

const client = createClient({
  url: process.env.TURSO_DATABASE_URL,
  authToken: process.env.TURSO_AUTH_TOKEN,
})`,
      }
    default:
      return {}
  }
}
