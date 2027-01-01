/** Keeps copies of the backups of Kloud itself, for when its server is lost. */
import {
  appendFile,
  mkdir,
  readdir,
  rename,
  rm,
  statfs,
} from 'node:fs/promises'
import { join } from 'node:path'
import type { JobFiles } from './database-jobs.js'
import { fileChecksum } from './postgres-storage.js'

export interface KloudBackupJob {
  id: string
  name: string
  size: number
  checksum: string
  parts: number
  keep: number
}
const names = /^kloud-\d{4}(-\d\d){5}\.backup$/
export async function keepKloudBackup(job: KloudBackupJob, files: JobFiles) {
  const root = process.env.BACKUP_DISK_ROOT
  if (!root) throw new Error('This server has no folder for backups')
  if (!names.test(job.name)) throw new Error('The backup has a strange name')
  const folder = join(root, 'kloud-itself')
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const disk = await statfs(folder)
  if (disk.bavail * disk.bsize < job.size + 64 * 1024 * 1024)
    throw new Error('This server has too little free space for the copy')
  const path = join(folder, job.name)
  const incoming = `${path}.part`
  await rm(incoming, { force: true })
  try {
    for (let part = 0; part < job.parts; part++)
      await appendFile(incoming, await files.part(part), { mode: 0o600 })
    // Read back from the disk, so this also notices a bad write.
    if ((await fileChecksum(incoming)) !== job.checksum)
      throw new Error('The copy is not the same as the backup')
    await rename(incoming, path)
  } finally {
    await rm(incoming, { force: true })
  }
  // The names sort by time. Only complete copies count.
  const old = (await readdir(folder)).filter((name) => names.test(name)).sort()
  for (const name of old.slice(0, Math.max(0, old.length - job.keep)))
    await rm(join(folder, name), { force: true })
  return { state: 'succeeded', result: {} }
}
