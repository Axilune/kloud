import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { requireUser, type Env } from './auth.js'
import { pool } from './db.js'

export async function migrateAppearance(db: Pick<PoolClient, 'query'>) {
  if (
    (await db.query('SELECT version FROM migrations WHERE version=45')).rowCount
  )
    return
  await db.query(`
    -- Nothing here means that the person follows the default for everyone.
    ALTER TABLE users ADD COLUMN content_width text;
    CREATE TABLE appearance (
      id boolean PRIMARY KEY DEFAULT true CHECK (id),
      content_width text NOT NULL DEFAULT 'comfortable'
    );
    INSERT INTO appearance DEFAULT VALUES;
    INSERT INTO migrations(version) VALUES(45);
  `)
}

const width = z.enum(['comfortable', 'wide', 'full'])
export const appearance = new Hono<Env>()
appearance.use('/appearance', requireUser)
appearance.use('/appearance/*', requireUser)
appearance.get('/appearance', async (c) =>
  c.json(
    (
      await pool.query(
        'SELECT a.content_width AS default_width,(SELECT content_width FROM users WHERE id=$1) AS own_width FROM appearance a',
        [c.get('user').id],
      )
    ).rows[0],
  ),
)
appearance.put('/appearance', async (c) => {
  const body = z
    .object({ width: width.nullable() })
    .strict()
    .parse(await c.req.json())
  await pool.query('UPDATE users SET content_width=$2 WHERE id=$1', [
    c.get('user').id,
    body.width,
  ])
  return c.json({ saved: true })
})
appearance.put('/appearance/default', async (c) => {
  if (!c.get('user').admin)
    throw new HTTPException(403, {
      message: 'Only an administrator can change this for everyone',
    })
  const body = z
    .object({ width })
    .strict()
    .parse(await c.req.json())
  await pool.query('UPDATE appearance SET content_width=$1', [body.width])
  return c.json({ saved: true })
})
