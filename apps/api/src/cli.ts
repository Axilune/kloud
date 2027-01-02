import {
  initializeGlobalAccounts,
  accountsEnabled,
  withAccounts,
  linkOrganizationAccount,
} from './global-accounts.js'
import { rawPool } from './db.js'
import { findOrganization } from './organizations.js'
import {
  organizationContext,
  organizationBrowserQuery,
} from './organization-context.js'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { pool, transaction } from './db.js'
import { token, digest, publicOrigin } from './security.js'
import { clearFactors } from './auth-factors.js'
const [command, login, organization] = process.argv.slice(2)
try {
  if (
    !['bootstrap', 'recover'].includes(command ?? '') ||
    !login ||
    !/^[^\s]{1,254}$/.test(login)
  )
    throw new Error('Usage: cli bootstrap|recover <email> [organization]')
  const who = login.toLowerCase()
  if (command === 'bootstrap' && !z.email().safeParse(who).success)
    throw new Error('Enter the email address of the new administrator')
  if (organization)
    organizationContext.enterWith(await findOrganization(organization))
  const registered = (
    await rawPool.query(
      "SELECT to_regclass('kloud_account_store') AS registered",
    )
  ).rows[0].registered
  if (registered) await initializeGlobalAccounts()
  // An older account without an email address is found by its username.
  const known =
    command === 'recover'
      ? (accountsEnabled() &&
          (
            await withAccounts(() =>
              pool.query('SELECT id FROM users WHERE lower(account_email)=$1', [
                who,
              ]),
            )
          ).rows[0]) ||
        (await pool.query('SELECT id FROM users WHERE username=$1', [who]))
          .rows[0]
      : null
  if (
    accountsEnabled() &&
    command === 'bootstrap' &&
    (
      await pool.query(
        'SELECT 1 FROM users WHERE admin AND NOT disabled LIMIT 1',
      )
    ).rowCount
  )
    throw new Error('An Organization Administrator already exists; use recover')
  let accountId: string | undefined
  const invitation = token()
  await withAccounts(() =>
    transaction(async (db) => {
      await db.query('SELECT pg_advisory_xact_lock(842192)')
      let id: string
      if (command === 'bootstrap') {
        if ((await db.query('SELECT 1 FROM users WHERE admin')).rowCount)
          throw new Error(
            'An Organization Administrator already exists; use recover',
          )
        id = randomUUID()
        await db.query(
          accountsEnabled()
            ? 'INSERT INTO users(id,username,account_email,admin) VALUES($1,$2,$2,true)'
            : 'INSERT INTO users(id,username,admin) VALUES($1,$2,true)',
          [id, who],
        )
      } else {
        const user = (
          await db.query(
            known
              ? 'SELECT id FROM users WHERE id=$1 FOR UPDATE'
              : 'SELECT id FROM users WHERE username=$1 FOR UPDATE',
            [known?.id ?? who],
          )
        ).rows[0]
        if (!user) throw new Error('User does not exist')
        id = user.id
        await db.query(
          'UPDATE users SET disabled=false,password_hash=NULL WHERE id=$1',
          [id],
        )
        await clearFactors(db, id)
      }
      accountId = id
      await db.query(
        `INSERT INTO invitations(token,user_id,expires) VALUES($1,$2,now()+interval '24 hours')`,
        [digest(invitation), id],
      )
    }),
  )
  if (accountsEnabled() && command === 'bootstrap')
    await transaction((db) =>
      linkOrganizationAccount(
        db,
        {
          id: accountId!,
          username: who,
          email: who,
          password_hash: null,
        },
        { admin: true, capabilities: [] },
      ),
    )
  console.log(
    `${publicOrigin}/enroll${organizationBrowserQuery()}#${invitation}`,
  )
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Command failed')
  process.exitCode = 1
} finally {
  await pool.end()
}
