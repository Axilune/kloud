/**
 * Updates of Kloud itself. This API only asks for a release: the updater from
 * the Compose file, which alone has access to Docker, carries it out.
 */
import { randomUUID } from 'node:crypto'
import { readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Hono } from 'hono'
import type { PoolClient } from 'pg'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { isNewer, isRelease } from '@kloud/protocol/version'
import { requireUser, type Env } from './auth.js'
import { rawPool } from './db.js'
import { backUpNow, demandOperator, isOperator } from './kloud-backup.js'
import { running } from './version.js'

type Database = Pick<PoolClient, 'query'>

export async function migrateKloudUpdates(db: Database) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=59')).rowCount)
    return
  await db.query(`
    CREATE TABLE kloud_update_settings(
      id integer PRIMARY KEY CHECK(id=1), automatic boolean NOT NULL DEFAULT true,
      releases jsonb NOT NULL DEFAULT '[]', checked timestamptz, problem text
    );
    INSERT INTO kloud_update_settings(id) VALUES(1);
    CREATE TABLE kloud_updates(
      id uuid PRIMARY KEY, from_version text NOT NULL, to_version text NOT NULL,
      state text NOT NULL DEFAULT 'waiting', step text, error text, log text,
      automatic boolean NOT NULL, requested_by text,
      created timestamptz NOT NULL DEFAULT now(), started timestamptz, finished timestamptz
    );
    CREATE UNIQUE INDEX kloud_updates_one ON kloud_updates((true)) WHERE finished IS NULL;
    INSERT INTO migrations(version) VALUES(59);
  `)
}

export interface Release {
  version: string
  notes: string
  url: string
  published: string
}
interface Update {
  id: string
  from_version: string
  to_version: string
  state: 'waiting' | 'running' | 'complete' | 'back' | 'failed'
  step: string | null
  error: string | null
  log: string | null
  automatic: boolean
  requested_by: string | null
  created: Date
  started: Date | null
  finished: Date | null
}
const requests = () =>
  process.env.KLOUD_REQUESTS_DIRECTORY ?? '/var/lib/kloud-requests'
const answers = () =>
  process.env.KLOUD_UPDATES_DIRECTORY ?? '/var/lib/kloud-updates'
const answer = (name: string) =>
  readFile(join(answers(), name), 'utf8').then(
    (text) => text.trim(),
    () => '',
  )
const settings = async () =>
  (await rawPool.query('SELECT * FROM kloud_update_settings WHERE id=1'))
    .rows[0] as {
    automatic: boolean
    releases: Release[]
    checked: Date | null
    problem: string | null
  }

/** Why this installation cannot replace itself, or null when it can. */
async function obstacle() {
  const seen = await stat(join(answers(), 'ready')).catch(() => null)
  if (!seen || Date.now() - seen.mtimeMs > 60000)
    return 'The updater is not running. It is part of compose.dashboard.yaml.'
  const text = await answer('ready')
  return text === 'ready' ? null : `${text}.`
}

const releaseList = z.array(
  z.object({
    tag_name: z.string(),
    draft: z.boolean(),
    prerelease: z.boolean(),
    body: z.string().nullish(),
    html_url: z.url({ protocol: /^https?$/ }),
    published_at: z.string().nullish(),
  }),
)
let checking: Promise<void> | undefined
export function checkReleases() {
  checking ??= (async () => {
    try {
      const response = await fetch(
        process.env.KLOUD_RELEASES_URL ||
          'https://api.github.com/repos/axilune/kloud/releases?per_page=30',
        {
          headers: {
            accept: 'application/vnd.github+json',
            'user-agent': 'kloud',
          },
          signal: AbortSignal.timeout(15000),
        },
      )
      if (!response.ok)
        throw new Error(`GitHub answered with status ${response.status}`)
      const found = releaseList
        .parse(await response.json())
        .filter((item) => !item.draft && !item.prerelease)
        .map((item) => ({
          version: item.tag_name.replace(/^v/, ''),
          notes: (item.body ?? '').slice(0, 10000),
          url: item.html_url,
          published: item.published_at ?? '',
        }))
        .filter((item) => isRelease(item.version))
        .sort((a, b) => (isNewer(a.version, b.version) ? -1 : 1))
      await rawPool.query(
        'UPDATE kloud_update_settings SET releases=$1,checked=now(),problem=NULL WHERE id=1',
        [JSON.stringify(found)],
      )
    } catch (error) {
      await rawPool.query(
        'UPDATE kloud_update_settings SET checked=now(),problem=$1 WHERE id=1',
        [
          error instanceof z.ZodError
            ? 'The list of releases could not be read'
            : error instanceof Error && error.message.startsWith('GitHub')
              ? error.message
              : 'GitHub could not be reached',
        ],
      )
    }
  })().finally(() => (checking = undefined))
  return checking
}
const newerThanThis = (releases: Release[]) =>
  releases.filter(
    (item) => !running.release || isNewer(item.version, running.version),
  )

/** Jobs whose result would get lost while the dashboard restarts. */
async function busy() {
  return (
    await rawPool.query(`SELECT
      EXISTS(SELECT 1 FROM service_runs WHERE status='running' AND created>now()-interval '2 hours')
      OR EXISTS(SELECT 1 FROM deployment_builds WHERE status='running' AND created>now()-interval '2 hours')
      OR EXISTS(SELECT 1 FROM database_jobs WHERE state='running' AND created>now()-interval '2 hours')
      OR EXISTS(SELECT 1 FROM server_moves WHERE state='running' AND created>now()-interval '6 hours') AS busy`)
  ).rows[0].busy as boolean
}
const finish = (id: string, state: string, error: string | null, log = '') =>
  rawPool.query(
    'UPDATE kloud_updates SET state=$2,error=$3,log=$4,step=NULL,finished=now() WHERE id=$1 AND finished IS NULL',
    [id, state, error, log.slice(-20000)],
  )

/** Starts the update that waits, once nothing would be interrupted. */
async function begin(update: Update) {
  const step = (text: string) =>
    rawPool.query('UPDATE kloud_updates SET step=$2 WHERE id=$1', [
      update.id,
      text,
    ])
  if (await busy()) {
    await step('Waiting for deployments and backups to finish')
    return
  }
  await step('Backing up Kloud')
  const problem = await backUpNow()
  if (problem)
    return void (await finish(
      update.id,
      'failed',
      `Nothing was changed, because the backup before the update did not work: ${problem}`,
    ))
  await rawPool.query(
    "UPDATE kloud_updates SET state='running',started=now(),step='Starting' WHERE id=$1",
    [update.id],
  )
  const file = join(requests(), 'request')
  await writeFile(`${file}.new`, `${update.id} ${update.to_version}\n`)
  await rename(`${file}.new`, file)
}
/** Reads from the updater how far it is. */
async function follow(update: Update) {
  const [version, state, ...text] = (await answer('state')).split(' ')
  const words = text.join(' ')
  if ((await answer('taken')) === update.id && version === update.to_version) {
    if (state === 'working')
      await rawPool.query('UPDATE kloud_updates SET step=$2 WHERE id=$1', [
        update.id,
        words,
      ])
    else if (state === 'done') {
      await finish(update.id, 'complete', null)
      return
    } else if (state === 'back' || state === 'failed') {
      await finish(update.id, state, words, await answer('log'))
      return
    }
  }
  if (Date.now() - update.started!.getTime() > 60 * 60000)
    await finish(
      update.id,
      'failed',
      'The updater did not say how it went.',
      await answer('log'),
    )
}
async function automatic() {
  const { automatic, releases } = await settings()
  const newest = newerThanThis(releases)[0]
  if (!automatic || !newest || !running.release || (await obstacle())) return
  // One that did not work is for a person to look at.
  const tried = await rawPool.query(
    "SELECT 1 FROM kloud_updates WHERE to_version=$1 AND state IN ('back','failed')",
    [newest.version],
  )
  if (tried.rowCount || (await busy())) return
  await request(newest.version, null)
}
const request = (version: string, person: string | null) =>
  rawPool.query(
    'INSERT INTO kloud_updates(id,from_version,to_version,automatic,requested_by) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
    [randomUUID(), running.version, version, !person, person],
  )

let ticking = false
/** Runs every few seconds. */
export async function updateTick() {
  if (ticking) return
  ticking = true
  try {
    const update = (
      await rawPool.query('SELECT * FROM kloud_updates WHERE finished IS NULL')
    ).rows[0] as Update | undefined
    if (update?.state === 'waiting') await begin(update)
    else if (update) await follow(update)
    else {
      const { checked } = await settings()
      if (!checked || Date.now() - checked.getTime() > 3600_000)
        await checkReleases()
      await automatic()
    }
  } finally {
    ticking = false
  }
}

/** A failed update, in words for Home. */
export async function updateProblem() {
  const last = (
    await rawPool.query(
      'SELECT to_version,state,error,finished FROM kloud_updates WHERE finished IS NOT NULL ORDER BY created DESC LIMIT 1',
    )
  ).rows[0]
  if (
    !last ||
    last.state === 'complete' ||
    !isNewer(last.to_version, running.version)
  )
    return null
  return {
    title: `The update to Kloud ${last.to_version} did not work`,
    detail: last.error as string,
    since: last.finished as Date,
  }
}

export const kloudUpdates = new Hono<Env>()
kloudUpdates.use('/kloud-version', requireUser)
kloudUpdates.use('/kloud-updates', requireUser)
kloudUpdates.use('/kloud-updates/*', requireUser)
kloudUpdates.get('/kloud-version', async (c) => {
  const operator = isOperator(c.get('user'))
  const newest = operator
    ? newerThanThis((await settings()).releases)[0]
    : undefined
  return c.json({
    ...running,
    update: running.release ? (newest?.version ?? null) : null,
  })
})
kloudUpdates.get('/kloud-updates', async (c) => {
  demandOperator(c.get('user'))
  const { automatic, releases, checked, problem } = await settings()
  const history = (
    await rawPool.query(
      'SELECT * FROM kloud_updates ORDER BY created DESC LIMIT 20',
    )
  ).rows as Update[]
  return c.json({
    ...running,
    automatic,
    checked,
    problem,
    obstacle: await obstacle(),
    newer: newerThanThis(releases),
    notes: releases.find((item) => item.version === running.version) ?? null,
    current: history.find((item) => !item.finished) ?? null,
    history: history.filter((item) => item.finished),
  })
})
kloudUpdates.put('/kloud-updates', async (c) => {
  demandOperator(c.get('user'))
  const body = z
    .object({ automatic: z.boolean() })
    .strict()
    .parse(await c.req.json())
  await rawPool.query(
    'UPDATE kloud_update_settings SET automatic=$1,checked=NULL WHERE id=1',
    [body.automatic],
  )
  return c.json({ saved: true })
})
kloudUpdates.post('/kloud-updates/check', async (c) => {
  demandOperator(c.get('user'))
  await checkReleases()
  return c.json({ checked: true })
})
kloudUpdates.post('/kloud-updates/install', async (c) => {
  const user = c.get('user')
  demandOperator(user)
  const { version } = z
    .object({ version: z.string() })
    .strict()
    .parse(await c.req.json())
  const { releases } = await settings()
  if (!newerThanThis(releases).some((item) => item.version === version))
    throw new HTTPException(409, {
      message: 'This release is not newer than what runs now',
    })
  const problem = await obstacle()
  if (problem) throw new HTTPException(409, { message: problem })
  if (!(await request(version, user.username)).rowCount)
    throw new HTTPException(409, { message: 'An update is already running' })
  void updateTick()
  return c.json({ started: true }, 202)
})
