import assert from 'node:assert/strict'
import { createPublicKey, verify } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { libsqlPublicKey, libsqlToken } from '@kloud/protocol/libsql'
import {
  outline,
  restoreStatements,
  splitStatements,
  tablesOf,
} from './libsql.js'

const all = async <T>(items: AsyncIterable<T>) => {
  const list: T[] = []
  for await (const item of items) list.push(item)
  return list
}
test('a token belongs to its database', () => {
  const password = Buffer.alloc(32, 7).toString('base64url')
  const [head, body, signature] = libsqlToken(password).split('.')
  const key = createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: libsqlPublicKey(password) },
    format: 'jwk',
  })
  assert.ok(
    verify(
      null,
      Buffer.from(`${head}.${body}`),
      key,
      Buffer.from(signature!, 'base64url'),
    ),
  )
  assert.throws(() => libsqlToken('short'))
})
test('splits statements, however the file is cut', async () => {
  const wanted = [
    `CREATE TABLE a(x TEXT DEFAULT 'it''s; "no')`,
    `INSERT INTO "a;b" VALUES('-- ;\n/*')`,
    `CREATE TRIGGER t AFTER INSERT ON a BEGIN SELECT CASE WHEN 1 THEN 2 END; DELETE FROM a; END`,
    `CREATE TEMP TRIGGER IF NOT EXISTS t2 AFTER INSERT ON a BEGIN SELECT 1;END`,
    `CREATE TABLE "end"([a;b] INT)`,
    `SELECT 1 -- last;\n+1`,
  ]
  const text = `-- a comment; here\n/* and; */\n${wanted.join(';\n')}`
  for (const size of [1, 2, 7, 1000]) {
    const bytes = Buffer.from(text)
    const parts = (async function* () {
      for (let at = 0; at < bytes.length; at += size)
        yield bytes.subarray(at, at + size)
    })()
    assert.deepEqual(await all(splitStatements(parts)), wanted, String(size))
  }
  await assert.rejects(
    all(
      splitStatements(
        (async function* () {
          yield "SELECT 'a"
        })(),
      ),
    ),
    /middle of a text/,
  )
})
test('reads an SQLite file and refuses what is incomplete', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kloud-libsql-'))
  try {
    const path = join(root, 'a.db')
    const db = new DatabaseSync(path)
    db.exec(
      `CREATE TABLE a(id INTEGER PRIMARY KEY AUTOINCREMENT,t TEXT,b BLOB,r REAL,g INT GENERATED ALWAYS AS (id*2));
       INSERT INTO a(t,b,r) VALUES('it''s; "x"',x'00ff',2.0),('a'||char(0)||'b',NULL,-9e999),('inf',NULL,1e300);
       INSERT INTO a(id,t) VALUES(9007199254740993,'big');
       CREATE VIRTUAL TABLE f USING fts5(x); INSERT INTO f VALUES('hello');
       CREATE INDEX i ON a(t); CREATE VIEW v AS SELECT * FROM a;
       CREATE TRIGGER tr AFTER INSERT ON a BEGIN DELETE FROM a WHERE id<0; END;`,
    )
    assert.deepEqual(tablesOf(await outline(path)).sort(), ['a', 'f'])
    const copy = new DatabaseSync(':memory:', { defensive: false } as object)
    for (const sql of await all(restoreStatements(path))) copy.exec(sql)
    for (const sql of [
      'SELECT CAST(id AS TEXT) AS id,hex(t) AS t,hex(b) AS b,r,typeof(r) AS k,CAST(g AS TEXT) AS g FROM a',
      "SELECT * FROM f WHERE f MATCH 'hello'",
      'SELECT name,CAST(seq AS TEXT) AS seq FROM sqlite_sequence',
      'SELECT type,name FROM sqlite_schema ORDER BY 1,2',
    ])
      assert.deepEqual(copy.prepare(sql).all(), db.prepare(sql).all(), sql)
    copy.close()
    db.close()
    for (const [text, problem] of [
      ['BEGIN TRANSACTION;\nCREATE TABLE a(x);\n', /its end is missing/],
      [
        'BEGIN;CREATE TABLE a(x);ROLLBACK; -- due to errors',
        /stopped by an error/,
      ],
      ["ATTACH 'x' AS y;", /something else/],
      ['hello', /something else/],
    ] as const) {
      const file = join(root, 'bad.sql')
      await writeFile(file, text)
      await assert.rejects(outline(file), problem)
    }
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => {})
  }
})
