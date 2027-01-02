import { test, expect } from '@playwright/test'
import { accountSchema, addAccount, removeAccount } from './fixtures/account'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'

const require = createRequire(
  new URL('../../api/package.json', import.meta.url),
)
const { Pool } = require('pg')
const { TOTP, Secret } = require('otpauth')

test('canceling a passkey leaves other second-factor methods available', async ({
  page,
}) => {
  let verifications = 0
  await page.addInitScript(() => {
    Object.defineProperty(navigator.credentials, 'get', {
      value: async () => {
        throw new DOMException('Canceled', 'NotAllowedError')
      },
    })
  })
  await page.route('**/api/auth/setup', (route) =>
    route.fulfill({ json: { required: false } }),
  )
  await page.route('**/api/auth/password', (route) =>
    route.fulfill({
      json: {
        status: 'second_factor_required',
        methods: ['passkey', 'totp'],
        emailAvailable: false,
        totpAvailable: true,
      },
    }),
  )
  await page.route('**/api/auth/factor/challenge', (route) =>
    route.fulfill({
      json: {
        options: {
          challenge: 'a'.repeat(43),
          rpId: 'localhost',
          userVerification: 'required',
          allowCredentials: [],
        },
      },
    }),
  )
  await page.route('**/api/auth/verify', (route) => {
    verifications++
    return route.fulfill({
      status: 401,
      json: { error: 'Unexpected assertion' },
    })
  })
  await page.goto('/login')
  await page.getByLabel('Email address', { exact: true }).fill('cancel-test')
  await page.getByLabel('Password', { exact: true }).fill('some password')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('radio', { name: 'Passkey', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(
    page.getByRole('radio', { name: 'Recovery code', exact: true }),
  ).toBeEnabled()
  await page
    .getByRole('radio', { name: 'Authenticator app', exact: true })
    .click()
  await expect(page.getByLabel('Authenticator app code')).toBeVisible()
  expect(verifications).toBe(0)
})

test('account security enables TOTP, recovery and passkeys while Email is unavailable', async ({
  page,
  context,
}) => {
  const db = new Pool({ connectionString: process.env.E2E_DATABASE_URL })
  const id = randomUUID(),
    username = 'security-' + id,
    password = 'a secure browser test password'
  await addAccount(db, id, username, password)
  try {
    const cdp = await context.newCDPSession(page)
    await cdp.send('WebAuthn.enable')
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    })
    await page.goto('/login?next=/account/security')
    await page.getByLabel('Email address', { exact: true }).fill(username)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(
      page.getByRole('heading', { name: 'Account and security', exact: true }),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Turn on codes by email', exact: true }),
    ).toBeDisabled()
    await page
      .getByRole('button', { name: 'Turn on the authenticator app' })
      .click()
    await page.getByLabel('Current password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await page.getByRole('button', { name: 'Show the QR code' }).click()
    await expect(
      page.getByRole('img', {
        name: 'Scan this QR code with your authenticator app',
      }),
    ).toBeVisible()
    const secret = await page.locator('code').innerText()
    await page
      .getByLabel('Verification code', { exact: true })
      .fill(new TOTP({ secret: Secret.fromBase32(secret) }).generate())
    await page
      .getByRole('button', { name: 'Verify and turn on', exact: true })
      .click()
    await expect(
      page.getByRole('heading', { name: 'Save your recovery codes' }),
    ).toBeVisible()
    const recovery = await page.locator('ul.font-mono li').allTextContents()
    expect(recovery).toHaveLength(10)
    await page.getByRole('button', { name: 'I have saved these codes' }).click()
    await page.getByRole('button', { name: 'Add passkey', exact: true }).click()
    await page.getByLabel('Current password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await page
      .getByRole('radio', { name: 'Recovery code', exact: true })
      .click()
    await page.getByLabel('Recovery code', { exact: true }).fill(recovery[0]!)
    await page.getByRole('button', { name: 'Verify code', exact: true }).click()
    await page.getByLabel('Passkey name').fill('Browser passkey')
    await page.getByRole('button', { name: 'Add passkey', exact: true }).click()
    await expect(
      page.getByRole('button', { name: 'Remove Browser passkey' }),
    ).toBeVisible()
    await context.clearCookies()
    await page.goto('/login?next=/account/security')
    await page.getByLabel('Email address', { exact: true }).fill(username)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(
      page.getByRole('radio', { name: 'Authenticator app', exact: true }),
    ).toBeVisible()
    await page.getByRole('radio', { name: 'Passkey', exact: true }).click()
    await expect(
      page.getByRole('heading', { name: 'Account and security', exact: true }),
    ).toBeVisible()

    // The passkey alone is enough, without a name, password or code.
    await context.clearCookies()
    await page.goto('/login?next=/account/security')
    const answer = page.waitForRequest('**/api/auth/passkey')
    await page.getByRole('button', { name: 'Sign in with a passkey' }).click()
    await expect(
      page.getByRole('heading', { name: 'Account and security', exact: true }),
    ).toBeVisible()
    // The same answer does not work twice.
    const again = await page.request.post('/api/auth/passkey', {
      data: (await answer).postDataJSON(),
      headers: { origin: 'http://localhost:5174' },
    })
    expect(again.status()).toBe(401)

    await db.query(
      `UPDATE ${await accountSchema(db)}.users SET disabled=true WHERE id=$1`,
      [id],
    )
    // An open page would go to the login by itself at the same moment.
    await page.goto('about:blank')
    await context.clearCookies()
    await page.goto('/login')
    await page.getByRole('button', { name: 'Sign in with a passkey' }).click()
    await expect(
      page.getByText('This passkey does not belong to an account', {
        exact: false,
      }),
    ).toBeVisible()
  } finally {
    await removeAccount(db, id)
    await db.end()
  }
})

test('invitation activation needs only a password', async ({ page }) => {
  const db = new Pool({ connectionString: process.env.E2E_DATABASE_URL })
  const { createHash, randomBytes } = await import('node:crypto')
  const id = randomUUID(),
    invitation = randomBytes(32).toString('base64url')
  await addAccount(db, id, 'invited-' + id)
  await db.query(
    `INSERT INTO ${await accountSchema(db)}.invitations(token,user_id,expires) VALUES($1,$2,now()+interval '1 hour')`,
    [createHash('sha256').update(invitation).digest('hex'), id],
  )
  try {
    await page.goto('/enroll#' + invitation)
    await page
      .getByLabel('Password', { exact: true })
      .fill('a secure invited user password')
    await page
      .getByLabel('Confirm password', { exact: true })
      .fill('a secure invited user password')
    await page
      .getByRole('button', { name: 'Set password', exact: true })
      .click()
    await expect(
      page.getByText('Your password is registered.', { exact: false }),
    ).toBeVisible()
    expect(
      (
        await db.query(
          `SELECT 1 FROM ${await accountSchema(db)}.passkeys WHERE user_id=$1`,
          [id],
        )
      ).rowCount,
    ).toBe(0)
  } finally {
    await removeAccount(db, id)
    await db.end()
  }
})
