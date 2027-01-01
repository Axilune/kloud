import { test, expect } from '@playwright/test'
import { cloud, home, password, workspace } from './fixtures/workspace'

const data =
  '/projects/shop/databases/40000000-0000-4000-8000-000000000001?tab=connect'

test('the whole connection address stays hidden, and can be copied that way', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await workspace(page)
  await page.goto(data)
  const copy = page.getByRole('button', { name: /^Copy/ }).first()
  await expect(copy).toBeVisible()
  for (const part of [password, 'kloud-postgres-data:5432', 'postgres://'])
    await expect(page.locator('main')).not.toContainText(part)
  await copy.click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    `postgres://kloud:${password}@kloud-postgres-data:5432/app`,
  )
  await expect(page.locator('main')).not.toContainText(password)
  await page.getByRole('button', { name: /^Show/ }).first().click()
  await expect(page.locator('main')).toContainText(password)
})

test('a dropdown is searched and used with the keyboard', async ({ page }) => {
  const { calls } = await workspace(page)
  await page.goto('/settings')
  const width = page.getByRole('combobox', { name: 'Width of pages' })
  await width.focus()
  await page.keyboard.press('Enter')
  await page.keyboard.type('whole')
  await expect(page.getByRole('option')).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect
    .poll(() => calls)
    .toEqual([{ method: 'PUT', path: '/appearance', body: { width: 'full' } }])
  await expect(width).toBeFocused()
})

test('a trusted friend gets a space without any limits to fill in', async ({
  page,
}) => {
  const { calls } = await workspace(page, {
    answers: { 'POST /spaces': { id: '30000000-0000-4000-8000-000000000009' } },
  })
  await page.goto('/people/new-space')
  await page.getByLabel('Name of the space').fill('Alex')
  await expect(page.getByLabel(/Memory for all their apps/)).toBeVisible()
  await page.getByRole('radio', { name: /Trusted friend/ }).click()
  await expect(page.getByLabel(/Memory for all their apps/)).toHaveCount(0)
  await page.getByRole('button', { name: 'Create space' }).click()
  await expect.poll(() => calls.length).toBeGreaterThan(0)
  expect(calls[0]).toMatchObject({
    method: 'POST',
    path: '/spaces',
    body: { name: 'Alex', limits: { trusted: true } },
  })
})

test('a friend sees their own space and no administration', async ({
  page,
}) => {
  await workspace(page, { friend: true })
  await page.goto('/')
  const navigation = page.getByRole('navigation').first()
  await expect(navigation.getByRole('link', { name: 'Apps' })).toBeVisible()
  for (const name of ['Servers', 'Private network', 'Public access'])
    await expect(page.getByRole('link', { name, exact: true })).toHaveCount(0)
  await expect(page.locator('main')).toContainText('without limits')
})

test('making an invited person an administrator does not disable them', async ({
  page,
}) => {
  const { calls, invited } = await workspace(page)
  await page.goto('/people?tab=accounts')
  await page
    .getByRole('button', { name: /(Edit|Manage).*new@example.test|^Edit$/ })
    .first()
    .click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Invited')
  await expect(dialog.getByRole('checkbox', { name: /disabled/i })).toHaveCount(
    0,
  )
  await dialog
    .getByRole('checkbox', { name: /Administrator/ })
    .first()
    .click()
  await dialog.getByRole('button', { name: /^Save/ }).click()
  await expect.poll(() => calls.length).toBe(1)
  expect(calls[0]!.path).toBe(`/admin/users/${invited}`)
  expect(calls[0]!.body.admin).toBe(true)
  expect(calls[0]!.body).not.toHaveProperty('disabled')
})

test('tags group the apps of a project', async ({ page }) => {
  const { calls } = await workspace(page)
  await page.goto('/projects/shop')
  await expect(page.getByRole('heading', { name: 'Websites' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'No tag' })).toBeVisible()
  await page.getByRole('button', { name: /tag.*Worker/i }).click()
  await page
    .getByRole('dialog')
    .getByLabel('Tag', { exact: true })
    .fill('websites')
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  // It joins the group that is there, whatever the capitals.
  await expect
    .poll(() => calls)
    .toEqual([
      {
        method: 'PUT',
        path: '/projects/shop/services/worker/tag',
        body: { tag: 'Websites' },
      },
    ])
})

const settings = '/projects/shop/applications/web?tab=settings'
test('deploying without downtime needs a domain', async ({ page }) => {
  await workspace(page)
  await page.goto(settings)
  await expect(
    page.getByRole('switch', { name: 'Deploy without downtime' }),
  ).toBeDisabled()
  await expect(page.locator('main')).toContainText('This needs a domain')
})
test('deploying without downtime checks the port of the domain', async ({
  page,
}) => {
  const { calls, app } = await workspace(page, {
    answers: {
      'GET /projects/shop/services/web/domains': [
        {
          id: '60000000-0000-4000-8000-000000000001',
          connector_id: cloud,
          config: {
            hostname: 'shop.example.test',
            path: '/',
            port: 3000,
            https: true,
            redirect: true,
            container: 'kloud-shop-web',
          },
          dns_status: {},
          certificate_state: 'ready',
        },
      ],
    },
  })
  await page.goto(settings)
  await page.getByRole('switch', { name: 'Deploy without downtime' }).click()
  await expect(page.getByLabel('Port of the app')).toHaveValue('3000')
  await page.getByRole('button', { name: 'Only save' }).click()
  await expect.poll(() => calls.length).toBe(1)
  expect(calls[0]).toMatchObject({
    method: 'PUT',
    path: `${app}/configuration`,
    body: {
      config: {
        deployment: {
          strategy: 'blue-green',
          allowDowntime: false,
          compatibilityReviewed: true,
          readiness: { http: { port: 3000, path: '/' } },
        },
      },
    },
  })
})

test('a pasted link that cannot be read explains how to connect it', async ({
  page,
}) => {
  await workspace(page, {
    answers: {
      'POST /git-link': {
        access: 'none',
        repository: 'someone/secret',
        provider_url: 'https://github.com',
        message: 'This repository is private, or it does not exist.',
        help: {
          can_connect: true,
          token: {
            provider: 'github',
            url: 'https://github.com/settings/personal-access-tokens/new',
            steps: ['Choose the repository', 'Allow reading its contents'],
          },
        },
      },
    },
  })
  await page.goto('/apps/new')
  await page
    .getByLabel('Repository link')
    .fill('https://github.com/someone/secret')
  await expect(page.locator('main')).toContainText(
    'This repository is private, or it does not exist.',
  )
})

const serverMove = '/projects/shop/services/web/server-move'
test('moving to another server says what happens before it starts', async ({
  page,
}) => {
  const plan = {
    problems: [],
    changes: ['Nothing changes in DNS.'],
    pause: 'storage',
    size: 1048576,
    from: 'Cloud',
    to: 'Home',
  }
  const { calls } = await workspace(page, {
    answers: { [`POST ${serverMove}`]: plan },
  })
  await page.goto(settings)
  await page.getByRole('button', { name: 'Choose server' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('It is away for a short time')
  await expect(dialog).toContainText('Nothing changes in DNS.')
  expect(calls.some((call) => call.body.confirm)).toBe(false)
  await dialog.getByRole('button', { name: 'Move app' }).click()
  await expect(dialog).toHaveCount(0)
  expect(calls.at(-1)!.body).toEqual({ to: home, confirm: true })
})
test('a move that is not possible cannot be started', async ({ page }) => {
  await workspace(page, {
    answers: {
      [`POST ${serverMove}`]: {
        problems: ['Port 25565 is already in use on Home'],
        changes: [],
        pause: 'none',
        size: 0,
        from: 'Cloud',
        to: 'Home',
      },
    },
  })
  await page.goto(settings)
  await page.getByRole('button', { name: 'Choose server' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('alert')).toContainText('Port 25565')
  await expect(dialog.getByRole('button', { name: 'Move app' })).toBeDisabled()
})
test('the old copy is only used again after a warning', async ({ page }) => {
  const copy = {
    id: '50000000-0000-4000-8000-000000000001',
    state: 'done',
    step: 'done',
    bytes: 1,
    error: null,
    finished: new Date().toISOString(),
    from_name: 'Home',
    to_name: 'Cloud',
  }
  const { calls } = await workspace(page, {
    answers: {
      [`GET ${serverMove}`]: {
        current: copy,
        copies: [copy],
        back: copy.id,
        servers: [{ id: home, name: 'Home' }],
      },
    },
  })
  await page.goto(settings)
  await page.getByRole('button', { name: 'Use it again' }).click()
  const warning = page.getByRole('alertdialog')
  await expect(warning).toContainText('since the move is not in it')
  expect(calls).toEqual([])
  await warning.getByRole('button', { name: 'Use old copy' }).click()
  await expect
    .poll(() => calls)
    .toEqual([{ method: 'POST', path: `${serverMove}/back`, body: {} }])
})

const code = 'ABCD-EFGH-JKMN-PQRS-TVWX-YZ23-4567-89AB'
const backupPlan = {
  enabled: true,
  encrypted: true,
  time: '03:00',
  timezone: 'Europe/Amsterdam',
  keep: 14,
  servers: [],
  s3: null,
  next_run: new Date().toISOString(),
}
const backupsOf = (settings: unknown) => ({
  settings,
  problem: null,
  servers: [],
  backups: settings
    ? [
        {
          id: '60000000-0000-4000-8000-000000000001',
          name: 'kloud-2027-01-01-03-00-00.backup',
          state: 'complete',
          created: new Date().toISOString(),
          size: 1000,
          error: null,
          rows: 10,
          kept: true,
          encrypted: false,
          copies: [],
        },
      ]
    : [],
})
test('backups of Kloud are encrypted unless someone turns it off', async ({
  page,
}) => {
  const { calls } = await workspace(page, {
    answers: {
      'GET /kloud-backup': backupsOf(null),
      'POST /kloud-backup/code': { code },
    },
  })
  await page.goto('/backups?tab=kloud')
  await page.getByRole('button', { name: 'Set up backups' }).click()
  const dialog = page.getByRole('dialog')
  const encrypt = dialog.getByRole('switch', { name: 'Encrypt backups' })
  await expect(encrypt).toBeChecked()
  await expect(dialog).toContainText(code)
  const next = dialog.getByRole('button', { name: 'Next' })
  await expect(next).toBeDisabled()
  await encrypt.click()
  await expect(dialog.getByRole('alert')).toContainText('every password')
  await expect(dialog).not.toContainText(code)
  await next.click()
  await dialog.getByRole('button', { name: 'Turn on backups' }).click()
  await expect
    .poll(() => calls.at(-1))
    .toMatchObject({ method: 'PUT', body: { encrypted: false } })
  expect(calls.at(-1)!.body).not.toHaveProperty('code')
})
test('encryption is turned off later only after the warning', async ({
  page,
}) => {
  const { calls } = await workspace(page, {
    answers: {
      'GET /kloud-backup': backupsOf(backupPlan),
      'POST /kloud-backup/code': { code },
    },
  })
  await page.goto('/backups?tab=kloud')
  await expect(page.locator('main')).toContainText('Not encrypted.')
  await page.getByRole('button', { name: 'Encryption' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('switch', { name: 'Encrypt backups' }).click()
  await expect(dialog.getByRole('alert')).toContainText('stay encrypted')
  await dialog.getByRole('button', { name: 'Turn off encryption' }).click()
  await expect
    .poll(() => calls.at(-1))
    .toMatchObject({ method: 'PUT', body: { encrypted: false, keep: 14 } })
  expect(calls.at(-1)!.body).not.toHaveProperty('code')
})

for (const width of [360, 1280, 2560])
  test(`pages fit at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await workspace(page)
    for (const path of [
      ...['/', '/apps', '/apps/new', '/activity', '/domains', '/servers'],
      ...['/people', '/people/new-space', '/settings', '/projects/shop'],
      ...[settings, data],
    ]) {
      await page.goto(path)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      await expect(page.getByText('Unable to open this page')).toHaveCount(0)
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        ),
        path,
      ).toBeLessThanOrEqual(0)
    }
  })
