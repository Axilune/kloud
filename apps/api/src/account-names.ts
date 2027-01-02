import type { PoolClient } from 'pg'
import { accountTable } from './account-invitations.js'

/** People used to have a username. Now that is only an older way to sign in. */
export async function migrateDisplayNames(db: Pick<PoolClient, 'query'>) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=66')).rowCount)
    return
  await db.query('ALTER TABLE users ADD COLUMN display_name text')
  await db.query('INSERT INTO migrations VALUES(66)')
}

/** Never a whole email address, because not everyone may see that. */
const shown = (row: string) =>
  `COALESCE(${row}.display_name,split_part(${row}.username,'@',1))`

/** SQL for the name of the account with this id, in every organization. */
export const nameOf = (id: string) =>
  `(SELECT ${shown('named')} FROM ${accountTable('users')} named WHERE named.id=${id})`
