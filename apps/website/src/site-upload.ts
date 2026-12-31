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
