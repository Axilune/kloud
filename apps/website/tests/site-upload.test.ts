import { test } from 'node:test'
import assert from 'node:assert/strict'
import { zipSync, strToU8 } from 'fflate'
import { readZip, sitePaths } from '../src/site-upload.ts'

test('a single outer folder is removed only for folders and archives', () => {
  const names = ['site/index.html', 'site/css/a.css', 'site/.DS_Store']
  assert.deepEqual(
    sitePaths(names, true).map((file) => file.path),
    ['index.html', 'css/a.css'],
  )
  assert.deepEqual(
    sitePaths(names, false).map((file) => file.path),
    ['site/index.html', 'site/css/a.css'],
  )
  assert.deepEqual(
    sitePaths(['index.html', 'css/a.css'], true).map((file) => file.path),
    ['index.html', 'css/a.css'],
  )
})
test('archives are unpacked and refused when too large', async () => {
  const zip = zipSync({
    'site/index.html': strToU8('<h1>hi</h1>'),
    '__MACOSX/site/._index.html': strToU8('x'),
  })
  const file = new File([zip as Uint8Array<ArrayBuffer>], 'site.zip')
  const entries = await readZip(file, 1000)
  assert.deepEqual(
    entries.map((entry) => entry.path),
    ['index.html'],
  )
  assert.equal(await entries[0]!.content.text(), '<h1>hi</h1>')
  await assert.rejects(readZip(file, 5), /too large/)
  await assert.rejects(
    readZip(new File(['nope'], 'a.zip'), 1000),
    /not be read/,
  )
})
