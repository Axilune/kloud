/**
 * Brings Kloud back from a backup file, on a new server or over this one:
 * docker compose -f compose.dashboard.yaml run --rm restore <file>
 */
import {
  access,
  chown,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { randomUUID } from 'node:crypto'
import {
  databaseUrl,
  deriveKey,
  dropDatabase,
  isEncrypted,
  keyNames,
  readRecoveryCode,
  restoreInto,
  unseal,
  withDatabase,
} from './kloud-backup-file.js'
import { latestMigration } from './migrate.js'

const args = process.argv.slice(2)
const replace = args.includes('--replace')
const file = args.find((item) => !item.startsWith('--'))
const keysFile = process.env.KLOUD_KEYS_FILE ?? '/run/kloud/api.env'
const archive = join(tmpdir(), `kloud-${randomUUID()}.dump`)
try {
  if (!file)
    throw new Error(
      'Name the backup file: run --rm restore kloud-2027-01-31-02-00-00.backup',
    )
  const path = resolve(process.env.KLOUD_RESTORE_FROM ?? '.', basename(file))
  await access(path).catch(() => {
    throw new Error(
      `${basename(file)} is not in this folder. Put it next to the compose file.`,
    )
  })
  const url = new URL(process.env.DATABASE_URL!)
  const name = decodeURIComponent(url.pathname.slice(1))
  const people = await withDatabase(url, async (db) => {
    const { exists } = (
      await db.query("SELECT to_regclass('users') IS NOT NULL AS exists")
    ).rows[0]
    return exists
      ? Number((await db.query('SELECT count(*) AS n FROM users')).rows[0].n)
      : 0
  })
  if (people && !replace)
    throw new Error(
      'This Kloud is already in use, and a restore replaces everything in it. Add --replace after the file name if you want that. What is there now is kept in the database server under another name.',
    )
  let code: string | null = null
  if (await isEncrypted(path)) {
    let text = process.env.KLOUD_RECOVERY_CODE
    if (!text) {
      const ask = createInterface({
        input: process.stdin,
        output: process.stdout,
      })
      text = await ask.question('Recovery code: ')
      ask.close()
    }
    code = readRecoveryCode(text)
    if (!code) throw new Error('A recovery code has eight groups of four')
  } else console.log('This backup is not encrypted, so it needs no code.')
  console.log('Opening the backup...')
  const details = await unseal(
    path,
    archive,
    code ? (salt) => deriveKey(code, salt) : null,
  )
  if (details.schema > latestMigration)
    throw new Error(
      'This backup comes from a newer Kloud. Update this one, then try again.',
    )
  const fresh = `kloud_restore_${randomUUID().replaceAll('-', '')}`
  console.log('Restoring the database...')
  try {
    await restoreInto(url, fresh, archive, details)
  } catch (error) {
    await dropDatabase(url, fresh)
    throw error
  }
  // The keys go first under another name, so that both change together.
  const lines = (await readFile(keysFile, 'utf8').catch(() => ''))
    .split('\n')
    .filter(
      (line) => line && !keyNames.some((key) => line.startsWith(`${key}=`)),
    )
  await writeFile(
    `${keysFile}.new`,
    [
      ...lines,
      ...keyNames.flatMap((key) =>
        details.keys[key] ? [`${key}=${details.keys[key]}`] : [],
      ),
      '',
    ].join('\n'),
    { mode: 0o400 },
  )
  // 1000 runs the API.
  if (process.getuid?.() === 0) await chown(`${keysFile}.new`, 1000, 1000)
  const before = `kloud_before_${new Date().toISOString().slice(0, 19).replace(/\D/g, '')}`
  await withDatabase(databaseUrl(url, 'postgres'), async (db) => {
    const quoted = (value: string) => `"${value.replaceAll('"', '""')}"`
    await db.query(
      `ALTER DATABASE ${quoted(name)} WITH ALLOW_CONNECTIONS false`,
    )
    await db.query(
      'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1',
      [name],
    )
    await db.query(`ALTER DATABASE ${quoted(name)} RENAME TO ${quoted(before)}`)
    await db.query(`ALTER DATABASE ${quoted(fresh)} RENAME TO ${quoted(name)}`)
    if (people)
      await db.query(
        `ALTER DATABASE ${quoted(before)} WITH ALLOW_CONNECTIONS true`,
      )
    else await db.query(`DROP DATABASE ${quoted(before)} WITH (FORCE)`)
  })
  await rename(`${keysFile}.new`, keysFile)
  const kept = Object.entries(details.settings).filter(
    ([key, value]) => value && value !== process.env[key],
  )
  console.log(`
Kloud is restored to ${details.created.slice(0, 16).replace('T', ' ')} UTC. Everyone has to sign in again.${people ? `\nThe data from before is kept in the database "${before}".` : ''}
${
  kept.length
    ? `
Put these lines in the .env file next to the compose file. Change PUBLIC_ORIGIN
only if the address of the dashboard changes:

${kept.map(([key, value]) => `${key}=${value}`).join('\n')}${details.settings.SMTP_USER ? '\nSMTP_PASSWORD=(not in the backup, enter it again)' : ''}
`
    : ''
}
Then start Kloud:

docker compose -f compose.dashboard.yaml up -d --force-recreate api website

Your servers connect by themselves when the dashboard has the same address as before.`)
} catch (error) {
  console.error(error instanceof Error ? error.message : 'The restore failed')
  process.exitCode = 1
} finally {
  await rm(archive, { force: true })
  await rm(`${keysFile}.new`, { force: true }).catch(() => undefined)
}
