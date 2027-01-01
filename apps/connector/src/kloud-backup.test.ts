import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { keepKloudBackup } from './kloud-backup.js'

test('a server keeps the newest copies of Kloud, and only good ones', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kloud-copy-'))
  const before = process.env.BACKUP_DISK_ROOT
  process.env.BACKUP_DISK_ROOT = root
  const folder = join(root, 'kloud-itself')
  const files = {
    part: async (index: number) => Buffer.from(['ab', 'c'][index]!),
    archive: async () => Buffer.alloc(0),
    send: async () => undefined,
  }
  const job = (
    day: number,
    checksum = createHash('sha256').update('abc').digest('hex'),
  ) => ({
    id: 'x',
    name: `kloud-2027-01-0${day}-02-00-00.backup`,
    size: 3,
    checksum,
    parts: 2,
    keep: 2,
  })
  try {
    for (const day of [1, 2, 3]) await keepKloudBackup(job(day), files)
    await writeFile(join(folder, 'mine.txt'), 'x')
    await assert.rejects(
      keepKloudBackup(job(4, 'wrong'), files),
      /not the same/,
    )
    assert.deepEqual((await readdir(folder)).sort(), [
      'kloud-2027-01-02-02-00-00.backup',
      'kloud-2027-01-03-02-00-00.backup',
      'mine.txt',
    ])
    assert.equal(String(await readFile(join(folder, job(3).name))), 'abc')
    await assert.rejects(
      keepKloudBackup(
        { ...job(5), name: '../kloud-2027-01-05-02-00-00.backup' },
        files,
      ),
      /strange name/,
    )
  } finally {
    if (before === undefined) delete process.env.BACKUP_DISK_ROOT
    else process.env.BACKUP_DISK_ROOT = before
    await rm(root, { recursive: true, force: true })
  }
})
