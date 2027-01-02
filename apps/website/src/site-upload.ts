export interface SiteEntry {
  path: string
  content: Blob
}
const ignored =
  /(?:^|\/)(?:__MACOSX|node_modules|\.git)(?:\/|$)|(?:^|\/)(?:\.DS_Store|Thumbs\.db)$/

/** Drops system files and, for a folder or archive, its single outer folder. */
export function sitePaths(paths: string[], unwrap: boolean) {
  const kept = paths.filter((path) => path && !ignored.test(path))
  const outer = kept[0]?.split('/')[0]
  const wrapped =
    unwrap && !!outer && kept.every((path) => path.startsWith(`${outer}/`))
  return kept.map((path) => ({
    source: path,
    path: wrapped ? path.slice(outer!.length + 1) : path,
  }))
}

export async function readFolder(files: File[]): Promise<SiteEntry[]> {
  const byPath = new Map(
    files.map((file) => [file.webkitRelativePath || file.name, file]),
  )
  return sitePaths([...byPath.keys()], true).map(({ source, path }) => ({
    path,
    content: byPath.get(source)!,
  }))
}

/** What was dropped on the page: a folder, or folders and files together. */
export async function readDropped(
  entries: FileSystemEntry[],
): Promise<SiteEntry[]> {
  const found = new Map<string, File>()
  const walk = async (entry: FileSystemEntry): Promise<void> => {
    if (entry.isFile)
      found.set(
        entry.fullPath.replace(/^\//, ''),
        await new Promise<File>((resolve, reject) =>
          (entry as FileSystemFileEntry).file(resolve, reject),
        ),
      )
    if (!entry.isDirectory || ignored.test(`/${entry.name}/`)) return
    const reader = (entry as FileSystemDirectoryEntry).createReader()
    // A browser gives them in parts, and an empty one is the last.
    for (;;) {
      const part = await new Promise<FileSystemEntry[]>((resolve, reject) =>
        reader.readEntries(resolve, reject),
      )
      if (!part.length) return
      for (const item of part) await walk(item)
    }
  }
  for (const entry of entries) await walk(entry)
  return sitePaths([...found.keys()], entries.length === 1).map(
    ({ source, path }) => ({ path, content: found.get(source)! }),
  )
}

export async function readZip(
  file: File,
  maxBytes: number,
): Promise<SiteEntry[]> {
  const { unzip } = await import('fflate')
  const data = new Uint8Array(await file.arrayBuffer())
  const contents = await new Promise<Record<string, Uint8Array>>(
    (resolve, reject) => {
      let total = 0
      unzip(
        data,
        {
          // Sizes are checked before anything is unpacked into memory.
          filter: (entry) => {
            if (entry.name.endsWith('/') || ignored.test(entry.name))
              return false
            total += entry.originalSize
            return total <= maxBytes
          },
        },
        (error, result) =>
          error
            ? reject(new Error('This ZIP file could not be read.'))
            : total > maxBytes
              ? reject(new Error('This ZIP file is too large once unpacked.'))
              : resolve(result),
      )
    },
  )
  return sitePaths(Object.keys(contents), true).map(({ source, path }) => ({
    path,
    content: new Blob([contents[source] as Uint8Array<ArrayBuffer>]),
  }))
}
