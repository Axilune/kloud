/**
 * People who manage some servers, and nothing else of this Kloud. They are in a
 * trusted space with chosen servers, so what they make themselves stays there.
 */
import type { PoolClient } from 'pg'

type Database = Pick<PoolClient, 'query'>
export async function migrateServerAdmins(db: Database) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=61')).rowCount)
    return
  // Whoever was trusted could use every server, and keeps that.
  await db.query(
    `UPDATE spaces SET limits=limits||'{"all_servers":true}' WHERE (limits->>'trusted')::boolean`,
  )
  await db.query('INSERT INTO migrations(version) VALUES(61)')
}
export async function serversManagedBy(
  db: Database,
  user: { id: string; admin: boolean },
): Promise<string[]> {
  // Those who run Kloud manage all servers anyway.
  if (user.admin) return []
  return (
    await db.query<{ id: string }>(
      `SELECT DISTINCT c.id FROM space_members m JOIN spaces s ON s.id=m.space
       JOIN connectors c ON s.limits->'servers' ? c.id::text
       WHERE m.user_id=$1 AND (s.limits->>'admin')::boolean AND (s.limits->>'trusted')::boolean AND NOT c.revoked`,
      [user.id],
    )
  ).rows.map((row) => row.id)
}
