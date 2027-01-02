import { posix } from 'node:path'

/**
 * Points every `env_file` at something that may be read: the variables of the
 * app for `.env`, as Dokploy does, or a file of the app's own repository.
 */
export async function environmentFiles(
  source: any,
  options: {
    /** Where the repository was when Compose resolved the paths. */
    root: string
    /** Folders whose `.env` stands for the variables of the app. */
    folders: string[]
    /** The file with the variables of the app. */
    own: string
    /** The real path, null without such a file, or '' to leave it out. */
    find: (path: string) => Promise<string | null>
    /** A shared space reads nothing else. Others may name files of the server. */
    guest: boolean
    place?: string
  },
) {
  const model = structuredClone(source)
  const { root, folders, own, find, guest, place = 'the repository' } = options
  const ownPaths = new Set(
    folders.map((folder) => posix.resolve(root, folder, '.env')),
  )
  for (const [name, service] of Object.entries(model.services ?? {}) as [
    string,
    any,
  ][]) {
    if (!service?.env_file) continue
    const files: { path: string; [key: string]: unknown }[] = []
    for (const item of [service.env_file].flat()) {
      const entry = typeof item === 'string' ? { path: item } : item
      const path = posix.resolve(root, String(entry?.path ?? ''))
      const shown = posix.relative(root, path)
      const says = `The service ${name} reads "${shown.startsWith('..') ? path : shown}" with env_file`
      const inside = path.startsWith(`${root}/`)
      if (!inside && !guest) {
        files.push(entry)
        continue
      }
      // Compose fills in variables later, which could lead anywhere.
      if (path.includes('$'))
        throw new Error(`${says}, and a variable cannot be part of that path`)
      if (!inside)
        throw new Error(
          `${says}, which is outside ${place}. Use "env_file: .env" to get the variables of the app.`,
        )
      const found = await find(shown)
      if (found?.includes('$'))
        throw new Error(`${says}, which leads to a path with a "$"`)
      if (found) files.push({ ...entry, path: found })
      // Last, so that what was set in Kloud wins over a file in Git.
      if (ownPaths.has(path)) files.push({ path: own, required: true })
      else if (found === null && entry.required !== false)
        throw new Error(
          `${says}, but that file is not in ${place}. Use "env_file: .env" to get the variables of the app.`,
        )
    }
    if (files.length) service.env_file = files
    else delete service.env_file
  }
  return model
}
