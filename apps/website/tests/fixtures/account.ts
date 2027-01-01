import { scryptSync } from 'node:crypto'

interface Database {
  query: (text: string, values?: unknown[]) => Promise<{ rows: any[] }>
}
/** The schema that holds the accounts of every organization. */
export async function accountSchema(db: Database) {
  const { rows } = await db.query(
    "SELECT n.nspname AS name FROM pg_constraint c JOIN pg_class t ON t.oid=c.confrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE c.conname='users_global_account_fkey' AND c.conrelid='public.users'::regclass",
  )
  return `"${rows[0].name}"`
}
export async function addAccount(
  db: Database,
  id: string,
  username: string,
  password?: string,
) {
  const salt = 'browser-test-salt'
  const hash =
    password && `${salt}:${scryptSync(password, salt, 64).toString('hex')}`
  await db.query(
    `INSERT INTO ${await accountSchema(db)}.users(id,username,password_hash) VALUES($1,$2,$3)`,
    [id, username, hash ?? null],
  )
  await db.query('INSERT INTO users(id,username) VALUES($1,$2)', [id, username])
}
export async function removeAccount(db: Database, id: string) {
  await db.query(`DELETE FROM ${await accountSchema(db)}.users WHERE id=$1`, [
    id,
  ])
}
