import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

test('connectors reach every address that is made for them, and others still need an origin', async () => {
  // Nothing listens there. Only the check in front of the routes matters.
  process.env.DATABASE_URL = 'postgresql://127.0.0.1:1/none'
  const { app } = await import('./app.js')
  const { pool } = await import('./db.js')
  const refused = async (path: string) =>
    /Invalid request origin/.test(
      await (await app.request(path, { method: 'POST' })).text(),
    )
  try {
    const paths = new Set(
      app.routes
        .filter(
          (route) =>
            route.method === 'POST' &&
            /^\/connectors\/[a-z]+\//.test(route.path),
        )
        .map((route) =>
          route.path.replace(':part', '1').replace(/:[a-z]+/g, randomUUID()),
        ),
    )
    assert.ok([...paths].some((path) => path.endsWith('/apply')))
    for (const path of paths)
      assert.equal(await refused(path), false, `${path} is refused`)
    assert.equal(await refused('/projects'), true)
  } finally {
    await pool.end()
  }
})
