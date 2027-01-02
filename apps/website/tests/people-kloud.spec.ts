import { test, expect } from '@playwright/test'
import { workspace } from './fixtures/workspace'

const nothing = {
  methods: [] as string[],
  email: null,
  emailAvailable: true,
  totpAvailable: true,
  passkeyAvailable: true,
  passkeys: [],
  recoveryCodesRemaining: 0,
}

test('people are split into the team and friends with a space', async ({
  page,
}) => {
  const person = (id: string, name: string, projects: string[]) => ({
    id,
    name,
    username: name,
    email: `${name.toLowerCase()}@example.test`,
    admin: false,
    capabilities: [],
    disabled: false,
    invited: false,
    enrolled: true,
    projects,
  })
  await workspace(page, {
    answers: {
      'GET /admin/users': [
        person('a', 'Robin', ['shop']),
        person('b', 'Sam', ['wiki']),
      ],
      'GET /spaces': {
        can_manage: true,
        spaces: [
          {
            id: 'space',
            name: 'Garden',
            limits: { memory_mb: 2048, cpus: 2, servers: [], domains: [] },
            servers: [],
            used: { memory_mb: 512, cpus: 1 },
            members: [{ id: 'b', name: 'Sam' }],
            projects: [{ slug: 'wiki', name: 'Wiki' }],
          },
        ],
      },
    },
  })
  await page.goto('/people')
  await expect(page.getByRole('table')).toContainText('Robin')
  await expect(page.getByRole('table')).not.toContainText('Sam')
  await expect(
    page.getByRole('button', { name: 'Manage Garden' }),
  ).toBeVisible()
  await page.goto('/people?tab=accounts')
  await page.getByRole('radio', { name: 'Friends' }).click()
  await expect(page.getByRole('table')).toContainText('Sam')
  await expect(page.getByRole('table')).not.toContainText('Robin')
})

test('a second step asks for the password and shows the codes once', async ({
  page,
}) => {
  let security = nothing
  const { calls } = await workspace(page, {
    answers: {
      'GET /auth/security': () => security,
      'POST /auth/security/reauth': { status: 'authenticated' },
      'POST /auth/security/enroll': {
        secret: 'ABCDEF',
        uri: 'otpauth://totp/Kloud:test?secret=ABCDEF',
      },
      'POST /auth/security/confirm': () => {
        security = { ...nothing, methods: ['totp'], recoveryCodesRemaining: 10 }
        return { recoveryCodes: ['code-one', 'code-two'] }
      },
    },
  })
  await page.goto('/account/security')
  await page
    .getByRole('button', { name: 'Turn on the authenticator app' })
    .click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Current password').fill('a made-up password')
  await dialog.getByRole('button', { name: 'Continue' }).click()
  await dialog.getByRole('button', { name: 'Show the QR code' }).click()
  await dialog.getByLabel('Verification code').fill('123456')
  await dialog.getByRole('button', { name: 'Verify and turn on' }).click()
  await expect(dialog.locator('ul.font-mono li')).toHaveCount(2)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'I have saved these codes' }).click()
  await expect(page.getByText('10 recovery codes left')).toBeVisible()
  expect(calls.map((call) => call.path)).toEqual([
    '/auth/security/reauth',
    '/auth/security/enroll',
    '/auth/security/confirm',
  ])
})

test('the width of pages is chosen with one click', async ({ page }) => {
  const { calls } = await workspace(page)
  await page.goto('/settings')
  await page
    .getByLabel('Width of pages', { exact: true })
    .getByRole('radio', { name: 'Full' })
    .click()
  await expect
    .poll(() => calls)
    .toEqual([{ method: 'PUT', path: '/appearance', body: { width: 'full' } }])
})

test('the pages of this group fit on a phone and a desktop', async ({
  page,
}, info) => {
  await workspace(page, {
    answers: {
      'GET /auth/security': nothing,
      'GET /organizations/current': { slug: 'default', name: 'Example' },
      'GET /organizations': [{ slug: 'default', name: 'Example', admin: true }],
      'GET /kloud-version': {
        version: '0.1.2',
        release: true,
        revision: null,
        update: '0.1.3',
      },
      'GET /kloud-updates': {
        version: '0.1.2',
        release: true,
        revision: null,
        automatic: false,
        checked: null,
        problem: null,
        obstacle: null,
        newer: [
          {
            version: '0.1.3',
            notes: '- Faster',
            url: 'https://example.test',
            published: '',
          },
        ],
        notes: null,
        current: null,
        history: [],
      },
      'GET /kloud-backup': { settings: null, backups: [] },
      'GET /integrations': {
        can: {
          connect: true,
          any_server: true,
          share_all: true,
          domains: 'shared',
        },
        projects: [],
        git: [],
        dns: [],
      },
    },
  })
  const pages = {
    '/people': 'People',
    '/people?tab=accounts': 'People',
    '/people/new-space': 'New space',
    '/integrations': 'Integrations',
    '/connect/cloudflare': 'Connect Cloudflare',
    '/settings': 'Settings',
    '/manage': 'Manage Kloud',
    '/manage?tab=updates': 'Manage Kloud',
    '/account/security': 'Account and security',
    '/about': 'About Kloud',
  }
  for (const width of [360, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    for (const [path, title] of Object.entries(pages)) {
      await page.goto(path)
      await expect(page.getByRole('heading', { level: 1 })).toContainText(title)
      await page.waitForLoadState('networkidle')
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        ),
        `${path} at ${width}`,
      ).toBeLessThanOrEqual(0)
      await info.attach(`${width}${path}`, {
        body: await page.screenshot({
          fullPage: true,
          path: process.env.SHOTS
            ? `${process.env.SHOTS}/${width}${path.replace(/\W/g, '-')}.png`
            : undefined,
        }),
        contentType: 'image/png',
      })
    }
  }
})
