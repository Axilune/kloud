/**
 * Copies a volume, or only what changed since the last copy. Runs in a container
 * of its own that has the volume and no network.
 *
 * What `pack` writes: four bytes with a length, that many bytes of compressed
 * JSON with every file and what is gone, and then an archive of the new ones.
 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { lstat, readdir, readlink, rm } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'

/** Path, what it is, and a mark that changes whenever the file does. */
export type Entry = [path: string, facts: string, mark: string]
export interface Header {
  entries: Entry[]
  deleted: string[]
  files: number
}
// Names can hold any byte, which this keeps apart.
const text = (value: Buffer) => value.toString('latin1')
const bytes = (value: string) => Buffer.from(value, 'latin1')
const at = (root: string, path: string) =>
  Buffer.concat([Buffer.from(`${root}/`), bytes(path)])

export async function list(root: string): Promise<Entry[]> {
  const entries: Entry[] = []
  const visit = async (path: string) => {
    let info
    try {
      info = await lstat(at(root, path), { bigint: true })
    } catch (error) {
      // Gone between looking at the folder and at the file.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    if (info.isSocket()) return
    const kind = info.isDirectory()
      ? 'd'
      : info.isSymbolicLink()
        ? 'l'
        : info.isFile()
          ? 'f'
          : 'o'
    const facts = [kind, info.mode, info.uid, info.gid]
    if (kind === 'f') facts.push(info.size, info.mtimeNs / 1000000000n)
    if (kind === 'l')
      facts.push(text(await readlink(at(root, path), { encoding: 'buffer' })))
    entries.push([path, facts.join(' '), `${info.ino} ${info.ctimeNs}`])
    if (kind !== 'd') return
    const names = await readdir(at(root, path), { encoding: 'buffer' }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return []
        throw error
      },
    )
    for (const name of names.map(text).sort())
      await visit(path === '.' ? name : `${path}/${name}`)
  }
  await visit('.')
  return entries
}
const kindOf = (entry: Entry) => entry[1][0]

/** What has to travel, when the other side already has `before`. */
export function difference(before: Entry[], now: Entry[]) {
  const old = new Map(before.map((entry) => [entry[0], entry]))
  const current = new Map(now.map((entry) => [entry[0], entry]))
  return {
    changed: now.filter((entry) => old.get(entry[0])?.[2] !== entry[2]),
    deleted: before
      .filter((entry) => {
        const same = current.get(entry[0])
        return !same || kindOf(same) !== kindOf(entry)
      })
      .map((entry) => entry[0]),
  }
}
/** The first thing that is not the same in a finished copy. */
export function mismatch(wanted: Entry[], found: Entry[]) {
  const have = new Map(found.map((entry) => [entry[0], entry[1]]))
  for (const [path, facts] of wanted)
    if (have.get(path) !== facts)
      return Buffer.from(path, 'latin1').toString('utf8')
  if (have.size !== wanted.length) return 'an extra file'
}

async function write(chunk: Uint8Array) {
  if (!process.stdout.write(chunk)) await once(process.stdout, 'drain')
}
async function tar(
  args: string[],
  input: 'pipe' | 'ignore',
  accept: number[],
  feed: (stdin: NodeJS.WritableStream) => Promise<void>,
  output?: (chunk: Uint8Array) => Promise<void>,
) {
  const child = spawn('tar', args, {
    stdio: [input, output ? 'pipe' : 'ignore', 'pipe'],
  })
  let errors = ''
  child.stderr!.on('data', (chunk) => (errors = (errors + chunk).slice(-2000)))
  const closed = once(child, 'close')
  child.stdin?.on('error', () => {})
  await Promise.all([
    child.stdin && feed(child.stdin),
    output &&
      (async () => {
        for await (const chunk of child.stdout!) await output(chunk)
      })(),
  ])
  const [code] = await closed
  if (!accept.includes(code))
    throw new Error(errors.trim().slice(-500) || `tar ended with ${code}`)
}
async function everything(stream: NodeJS.ReadableStream) {
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}

export async function pack(root: string, last: boolean) {
  const known = await everything(process.stdin)
  const before: Entry[] = known.length
    ? JSON.parse(gunzipSync(known).toString())
    : []
  // Looked at before the copy, so a later change is found the next time.
  const entries = await list(root)
  const { changed, deleted } = difference(before, entries)
  const header = gzipSync(
    JSON.stringify({
      entries,
      deleted,
      files: changed.length,
    } satisfies Header),
  )
  const length = Buffer.alloc(4)
  length.writeUInt32BE(header.length)
  await write(length)
  await write(header)
  if (!changed.length) return
  await tar(
    [
      '--create',
      '--file=-',
      `--directory=${root}`,
      '--format=posix',
      '--numeric-owner',
      '--sparse',
      '--xattrs',
      '--xattrs-include=user.*',
      '--null',
      '--no-recursion',
      '--files-from=-',
      // The app still works on them the first time. The second copy is exact.
      ...(last ? [] : ['--ignore-failed-read', '--warning=no-file-changed']),
    ],
    'pipe',
    last ? [0] : [0, 1],
    async (stdin) => {
      for (const [path] of changed)
        if (!stdin.write(Buffer.concat([bytes(path), Buffer.from([0])])))
          await once(stdin, 'drain')
      stdin.end()
    },
    write,
  )
}
export async function unpack(root: string, first: boolean, last: boolean) {
  if (first)
    for (const name of await readdir(root, { encoding: 'buffer' }))
      await rm(at(root, text(name)), { recursive: true, force: true })
  const stream = process.stdin[Symbol.asyncIterator]()
  let held = Buffer.alloc(0)
  const take = async (size: number) => {
    while (held.length < size) {
      const next = await stream.next()
      if (next.done) throw new Error('The copy ended too early')
      held = Buffer.concat([held, next.value as Buffer])
    }
    const taken = held.subarray(0, size)
    held = held.subarray(size)
    return taken
  }
  const header = JSON.parse(
    gunzipSync(await take((await take(4)).readUInt32BE())).toString(),
  ) as Header
  for (const path of header.deleted)
    await rm(at(root, path), { recursive: true, force: true })
  if (header.files)
    await tar(
      [
        '--extract',
        '--file=-',
        `--directory=${root}`,
        '--numeric-owner',
        '--same-owner',
        '--preserve-permissions',
        '--delay-directory-restore',
        '--sparse',
        '--xattrs',
        '--xattrs-include=user.*',
      ],
      'pipe',
      [0],
      async (stdin) => {
        const pass = async (chunk: Buffer) => {
          if (chunk.length && !stdin.write(chunk)) await once(stdin, 'drain')
        }
        await pass(held)
        for (;;) {
          const next = await stream.next()
          if (next.done) break
          await pass(next.value as Buffer)
        }
        stdin.end()
      },
    )
  if (!last) return
  const wrong = mismatch(header.entries, await list(root))
  if (wrong) throw new Error(`The copy is not the same: ${wrong}`)
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [, , action, ...flags] = process.argv
  const last = flags.includes('last')
  try {
    if (action === 'pack') await pack('/data', last)
    else await unpack('/data', flags.includes('first'), last)
  } catch (error) {
    console.error((error as Error).message)
    process.exitCode = 1
  }
}
