/** Reads and writes the SQL files and SQLite files of libSQL databases. */
import { createReadStream } from 'node:fs'
import { open } from 'node:fs/promises'
import { createGunzip } from 'node:zlib'

const space = /\s/
/** One statement at a time, also when texts or triggers hold a semicolon. */
export async function* splitStatements(chunks: AsyncIterable<Buffer | string>) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let text = '',
    at = 0,
    // What ends the text, name or comment that it is in.
    until: string | null = null,
    comment = false,
    started = -1,
    trigger = false,
    word = '',
    // The last two words or signs, as `; END` is what ends a trigger.
    before = '',
    latest = ''
  const words: string[] = []
  const note = (token: string) => {
    before = latest
    latest = token
  }
  const endWord = () => {
    if (!word) return
    if (words.length < 4) words.push(word.toUpperCase())
    note(word.toUpperCase())
    word = ''
    if (words[0] === 'CREATE')
      trigger ||=
        words[1] === 'TRIGGER' ||
        (/^TEMP/.test(words[1] ?? '') && words[2] === 'TRIGGER')
  }
  const reset = () => {
    started = -1
    trigger = false
    words.length = 0
    before = latest = ''
  }
  function* walk(last: boolean) {
    while (at < text.length) {
      if (until) {
        const end = text.indexOf(until, at)
        if (end < 0) {
          // The end itself can be cut in two.
          at = Math.max(at, text.length - until.length + 1)
          if (last) at = text.length
          break
        }
        at = end + until.length
        until = null
        comment = false
        continue
      }
      const char = text[at]!
      if ((char === '-' || char === '/') && at + 1 >= text.length && !last)
        break
      if (char === '-' && text[at + 1] === '-') {
        endWord()
        until = '\n'
        comment = true
        at += 2
        continue
      }
      if (char === '/' && text[at + 1] === '*') {
        endWord()
        until = '*/'
        comment = true
        at += 2
        continue
      }
      if (!space.test(char) && char !== ';' && started < 0) started = at
      if (char === "'" || char === '"' || char === '`' || char === '[') {
        endWord()
        if (words.length < 4) words.push(char)
        note(char)
        until = char === '[' ? ']' : char
      } else if (/[A-Za-z0-9_$\u0080-\uffff]/.test(char)) word += char
      else {
        endWord()
        if (
          char === ';' &&
          (!trigger || (latest === 'END' && before === ';'))
        ) {
          if (started >= 0) yield text.slice(started, at)
          text = text.slice(at + 1)
          at = 0
          reset()
          continue
        }
        if (!space.test(char)) note(char)
      }
      at++
    }
    if (started < 0) {
      text = text.slice(at)
      at = 0
    }
  }
  for await (const chunk of chunks) {
    text +=
      typeof chunk === 'string'
        ? chunk
        : decoder.decode(chunk, { stream: true })
    yield* walk(false)
    if (text.length > 512 * 1024 * 1024)
      throw new Error('A single statement in this file is too large')
  }
  text += decoder.decode()
  yield* walk(true)
  if (until && !comment)
    throw new Error('This file ends in the middle of a text')
  if (started >= 0 && text.slice(started).trim()) yield text.slice(started)
}

async function head(path: string) {
  const file = await open(path, 'r')
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(16), 0, 16, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await file.close()
  }
}
const name = (value: string) => `"${value.replaceAll('"', '""')}"`
function literal(value: unknown) {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'bigint') return String(value)
  if (typeof value === 'number')
    return Number.isFinite(value)
      ? /[.e]/.test(String(value))
        ? String(value)
        : `${value}.0`
      : value > 0
        ? '9e999'
        : '-9e999'
  if (typeof value === 'string')
    return value.includes('\0')
      ? `CAST(X'${Buffer.from(value).toString('hex')}' AS TEXT)`
      : `'${value.replaceAll("'", "''")}'`
  return `X'${Buffer.from(value as Uint8Array).toString('hex')}'`
}
/** The file of an SQLite database, as the statements that make it. */
async function* sqliteStatements(path: string) {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(path, {
    readOnly: true,
    enableForeignKeyConstraints: false,
    allowExtension: false,
  })
  try {
    db.exec('PRAGMA trusted_schema=OFF')
    const schema = db
      .prepare(
        `SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
         ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'view' THEN 2 ELSE 3 END,rowid`,
      )
      .all() as { type: string; name: string; sql: string }[]
    for (const item of schema) {
      yield item.sql
      if (item.type !== 'table' || /^CREATE\s+VIRTUAL/i.test(item.sql)) continue
      const columns = (
        db.prepare(`PRAGMA table_xinfo(${name(item.name)})`).all() as {
          name: string
          hidden: number
        }[]
      )
        .filter((column) => !column.hidden)
        .map((column) => name(column.name))
        .join(',')
      const rows = db.prepare(`SELECT ${columns} FROM ${name(item.name)}`)
      rows.setReadBigInts(true)
      rows.setReturnArrays(true)
      for (const row of rows.iterate() as Iterable<unknown>)
        yield `INSERT INTO ${name(item.name)}(${columns}) VALUES(${(row as unknown[]).map(literal).join(',')})`
    }
    if (schema.some((item) => /\bAUTOINCREMENT\b/i.test(item.sql)))
      for (const row of db
        .prepare(
          'SELECT name,CAST(CAST(seq AS INTEGER) AS TEXT) AS seq FROM sqlite_sequence',
        )
        .all() as { name: string; seq: string }[])
        yield `INSERT INTO sqlite_sequence VALUES(${literal(row.name)},${row.seq})`
  } finally {
    db.close()
  }
}

const identifier = String.raw`("(?:[^"]|"")+"|'(?:[^']|'')+'|\x60(?:[^\x60]|\x60\x60)+\x60|\[[^\]]+\]|[^\s("'\x60\[;.]+)`
const plain = (text: string) =>
  /^["'`]/.test(text)
    ? text.slice(1, -1).replaceAll(text[0]! + text[0]!, text[0]!)
    : text.startsWith('[')
      ? text.slice(1, -1)
      : text
const schema = String.raw`(?:(?:main|"main")\s*\.\s*)?`
const shapes = {
  table: new RegExp(
    String.raw`^CREATE\s+(VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${schema}${identifier}`,
    'i',
  ),
  insert: new RegExp(
    String.raw`^(?:INSERT(?:\s+OR\s+\w+)?|REPLACE)\s+INTO\s+${schema}${identifier}`,
    'i',
  ),
  index: new RegExp(
    String.raw`^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?${schema}${identifier}\s+ON\s+${identifier}`,
    'i',
  ),
  trigger: new RegExp(
    String.raw`^CREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?${schema}${identifier}[\s\S]*?\sON\s+${identifier}`,
    'i',
  ),
  view: new RegExp(
    String.raw`^CREATE\s+VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?${schema}${identifier}`,
    'i',
  ),
}
export interface Statement {
  kind: 'table' | 'virtual' | 'insert' | 'index' | 'trigger' | 'view'
  /** The table that it belongs to, or the name of the view. */
  table: string
  name: string
  sql: string
}
/** Infinity, which the server writes in a way that it cannot read. */
const infinite = (sql: string) =>
  /\binf\b/i.test(sql)
    ? sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|\binf\b/gi, (part) =>
        part.toLowerCase() === 'inf' ? '9e999' : part,
      )
    : sql
function understand(sql: string): Statement | 'end' | 'other' | null {
  const table = shapes.table.exec(sql)
  if (table) {
    const own = plain(table[2]!)
    return { kind: table[1] ? 'virtual' : 'table', table: own, name: own, sql }
  }
  const insert = shapes.insert.exec(sql)
  if (insert) {
    const into = plain(insert[1]!)
    // How a dump stores tables like those for text search.
    if (/^sqlite_(?:schema|master)$/i.test(into)) {
      const made = /(CREATE\s+VIRTUAL\s+TABLE(?:[^']|'')*)'\s*\)$/i.exec(sql)
      return made ? understand(made[1]!.replaceAll("''", "'")) : 'other'
    }
    return { kind: 'insert', table: into, name: into, sql: infinite(sql) }
  }
  for (const kind of ['index', 'trigger'] as const) {
    const match = shapes[kind].exec(sql)
    if (match)
      return { kind, table: plain(match[2]!), name: plain(match[1]!), sql }
  }
  const view = shapes.view.exec(sql)
  if (view) {
    const own = plain(view[1]!)
    return { kind: 'view', table: own, name: own, sql }
  }
  if (/^(?:COMMIT|END)\b/i.test(sql)) return 'end'
  if (/^ROLLBACK\b/i.test(sql))
    throw new Error('This backup is incomplete: it was stopped by an error')
  // Around the data, and done by Kloud itself when it restores.
  if (
    /^(?:PRAGMA|BEGIN|ANALYZE|DELETE\s+FROM\s+"?sqlite_sequence)\b/i.test(sql)
  )
    return null
  return 'other'
}
export async function* readStatements(path: string) {
  const first = await head(path)
  const sqlite = first.toString('latin1').startsWith('SQLite format 3\0')
  const zipped = first[0] === 0x1f && first[1] === 0x8b
  const file = sqlite ? null : createReadStream(path)
  const text = zipped && file ? file.pipe(createGunzip()) : file
  if (file && text !== file) file.on('error', (error) => text!.destroy(error))
  let begun = false
  let complete = false
  try {
    for await (const sql of text
      ? splitStatements(text)
      : sqliteStatements(path)) {
      begun ||= /^BEGIN\b/i.test(sql)
      const statement = understand(sql)
      if (statement === 'end') complete = true
      else if (statement === 'other')
        throw new Error(
          `This file holds something else than tables and rows: ${sql.slice(0, 80)}`,
        )
      else if (statement) yield statement
    }
  } finally {
    file?.destroy()
  }
  if (begun && !complete)
    throw new Error('This backup is incomplete: its end is missing')
}
/** What belongs to other tables and is made again together with them. */
export function belongings(all: { kind: string; name: string; sql: string }[]) {
  const vectors = all
    .filter(
      (item) =>
        item.kind === 'index' && /\blibsql_vector_idx\b/i.test(item.sql),
    )
    .map((item) => `${item.name}_shadow`)
  const virtual = all
    .filter((item) => item.kind === 'virtual')
    .map((item) => `${item.name}_`)
  return {
    /** Built by the index itself. */
    skip: (table: string) =>
      table === 'libsql_vector_meta_shadow' || vectors.includes(table),
    /** The virtual table that keeps its data here. */
    owner: (table: string) =>
      virtual.find((prefix) => table.startsWith(prefix))?.slice(0, -1) ?? null,
  }
}
/** All but the rows, which is enough to plan a restore. */
export async function outline(path: string) {
  const found: Statement[] = []
  for await (const statement of readStatements(path))
    if (statement.kind !== 'insert')
      found.push({ ...statement, sql: statement.sql.slice(0, 100000) })
  return found
}
/** The names that a person knows, without what belongs to others. */
export function tablesOf(found: { kind: string; name: string; sql: string }[]) {
  const { skip, owner } = belongings(found)
  return [
    ...new Set(
      found
        .filter(
          (item) =>
            (item.kind === 'table' || item.kind === 'virtual') &&
            !skip(item.name) &&
            !owner(item.name),
        )
        .map((item) => item.name),
    ),
  ]
}
/** What to run for a restore, without the transaction around it. */
export async function* restoreStatements(path: string) {
  const { skip, owner } = belongings(await outline(path))
  for await (const { kind, table, name: own, sql } of readStatements(path)) {
    if (skip(table)) continue
    if (owner(table)) {
      // Made together with the virtual table, which also fills them a little.
      if (kind === 'table') yield `DELETE FROM ${name(own)}`
      else if (kind === 'insert') yield sql
      continue
    }
    if (kind === 'insert' && table === 'sqlite_sequence') {
      const of = /VALUES\s*\(\s*('(?:[^']|'')*')/i.exec(sql)?.[1]
      if (of) yield `DELETE FROM sqlite_sequence WHERE name=${of}`
    }
    yield sql
  }
}
export const quoteName = name
export const quoteText = literal
