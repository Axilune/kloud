import { test, expect, type Page } from '@playwright/test'
import { s3App } from '@kloud/protocol/buckets'
import {
  app,
  cloud,
  database,
  password,
  revision,
  workspace,
} from './fixtures/workspace'

const store = `/projects/shop/databases/${database}`
const day = (ago: number) => new Date(Date.now() - ago * 86400000).toISOString()
const archive = (id: string, created: string, more: object = {}) => ({
  id,
  state: 'complete',
  destination_name: 'Cloud',
  policy: 'daily',
  created,
  metadata: { size: 5_000_000, kind: 'disk', sourceVersion: '17.6' },
  ...more,
})
const onS3 = {
  destination_name: 'Hetzner S3',
  metadata: { size: 5_000_000, kind: 's3', sourceVersion: '17.6' },
}
const policy = {
  id: 'daily',
  name: 'Every day at 03:00',
  enabled: true,
  next_run: day(-1),
  config: {
    timezone: 'Europe/Amsterdam',
    tables: null,
    destinations: [{ destination: 'disk', keep: 7 }, { destination: 's3' }],
  },
}
const today = day(0),
  yesterday = day(1)
const detail = (more: object = {}) => ({
  id: database,
  name: 'Data',
  slug: 'data',
  engine: 'postgres',
  version: '17.6',
  connector_id: cloud,
  state: 'ready',
  jobs: [],
  archives: [
    archive('a', today),
    archive('b', today, onS3),
    archive('c', yesterday),
    archive('d', day(3), {
      state: 'failed',
      metadata: { error: 'No space left' },
    }),
  ],
  policies: [policy],
  runtime: { state: 'running' },
  live_logs: true,
  public: null,
  ...more,
})
const places = [
  {
    id: 'disk',
    name: 'Cloud',
    kind: 'disk',
    connector_id: cloud,
    built_in: true,
  },
  { id: 's3', name: 'Hetzner S3', kind: 's3', connector_id: cloud },
]
const answers = (more: Record<string, unknown> = {}) => ({
  [`GET ${store}`]: detail(),
  'GET /projects/shop/databases/destinations/list': places,
  'GET /projects/shop/databases/hosts/list': [{ id: cloud, name: 'Cloud' }],
  ...more,
})
const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - innerWidth)

test('the copies of one backup are one row, and each is deleted alone', async ({
  page,
}) => {
  const { calls } = await workspace(page, { answers: answers() })
  await page.goto(`${store}?tab=backups`)
  const rows = page.locator('tbody tr')
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(0)).toContainText('Complete')
  await expect(rows.nth(0)).toContainText('Hetzner S3')
  await expect(rows.nth(1)).toContainText('Only on its server')
  await expect(rows.nth(2)).toContainText('No space left')
  await rows
    .nth(0)
    .getByRole('button', { name: /^More for/ })
    .click()
  await page.getByRole('menuitem', { name: 'Delete from Hetzner S3' }).click()
  const question = page.getByRole('alertdialog')
  await expect(question).toContainText('removed from Hetzner S3')
  expect(calls).toEqual([])
  await question.getByRole('button', { name: 'Delete backup' }).click()
  await expect
    .poll(() => calls)
    .toMatchObject([{ method: 'DELETE', path: `${store}/archives/b` }])
})

test('a restore reads the copy that someone picks', async ({ page }) => {
  const { calls } = await workspace(page, {
    answers: answers({
      [`POST ${store}/inspections`]: { id: 'look' },
      [`GET ${store}/inspections/look`]: {
        state: 'succeeded',
        log: '',
        result: {
          source: { engine: 'postgres', version: '17.6', items: ['orders'] },
          current: [{ name: 'orders', bytes: 1 }],
          bytes: 1,
        },
      },
    }),
  })
  await page.goto(`${store}?tab=backups`)
  await page
    .getByRole('button', { name: /^Restore the backup/ })
    .first()
    .click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('combobox', { name: 'Read it from' }).click()
  await page.getByRole('option', { name: 'Hetzner S3' }).click()
  await dialog.getByRole('button', { name: 'Look at it first' }).click()
  await expect(dialog).toContainText('Replace the data in Data?')
  expect(calls).toMatchObject([
    { path: `${store}/inspections`, body: { archive: 'b' } },
  ])
})

test('a backup is made from every tab of a database', async ({ page }) => {
  const { calls } = await workspace(page, { answers: answers() })
  await page.goto(store)
  await expect(
    page.getByRole('img', { name: /^Last 14 days: 2 days with a backup/ }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Back up now' }).click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Back up' })
    .click()
  await expect
    .poll(() => calls)
    .toMatchObject([
      {
        path: `${store}/backups`,
        body: { tables: null, destinations: [{ destination: 'server' }] },
      },
    ])
})

test('each part of the login is hidden until someone asks', async ({
  page,
}) => {
  await workspace(page, { answers: answers() })
  await page.goto(`${store}?tab=connect`)
  const main = page.locator('main')
  await expect(main).toContainText('process.env.DATABASE_URL')
  await expect(main).not.toContainText('kloud-postgres-data')
  await page.getByRole('button', { name: 'Show the login' }).click()
  await expect(main).toContainText('kloud-postgres-data')
  await expect(main).toContainText(password)
})

test('a database is only opened to the addresses that were filled in', async ({
  page,
}) => {
  const { calls } = await workspace(page, { answers: answers() })
  await page.goto(`${store}?tab=connect`)
  const only = page.getByLabel('Only these IP addresses')
  await only.fill('203.0.113.7, 198.51.100.0/24')
  // Only the switch opens it, not the Enter key in the field.
  await only.press('Enter')
  expect(calls).toEqual([])
  await page.getByRole('switch', { name: 'Open to the internet' }).click()
  await expect
    .poll(() => calls)
    .toMatchObject([
      {
        method: 'PUT',
        path: `${store}/public`,
        body: { sources: ['203.0.113.7', '198.51.100.0/24'] },
      },
    ])
})

test('the settings of a database have its version and its moves', async ({
  page,
}) => {
  await workspace(page, { answers: answers() })
  await page.goto(`${store}?tab=settings`)
  for (const name of ['Version', 'Move'])
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
  for (const name of [
    'Move to another server',
    'Move to another project or space',
  ])
    await expect(
      page.getByRole('listitem').filter({ hasText: name }),
    ).toBeVisible()
})

const s3 = '/projects/shop/services/web'
const second = '40000000-0000-4000-8000-000000000002'
const two = (details: object) => ({
  ...answers({
    'GET /apps': {
      can_create_project: true,
      spaces: [],
      projects: [
        { slug: 'shop', name: 'Shop', standalone: false, space: null },
      ],
      apps: [
        app('web', 'Web', {
          volumes: [
            { name: 'files', size: 3e9, share: 1, limit: 50, over: false },
          ],
        }),
        app('data', 'Data', {
          type: 'database',
          id: database,
          kind: 'PostgreSQL',
        }),
        app('cache', 'Cache', { type: 'database', id: second, kind: 'Valkey' }),
      ],
    },
    [`GET /projects/shop/databases/${second}`]: details,
  }),
})
test('all databases with a schedule are backed up at once', async ({
  page,
}) => {
  const { calls } = await workspace(page, {
    answers: two(detail({ policies: [], archives: [] })),
  })
  await page.goto('/backups')
  await expect(page.getByRole('link', { name: 'Set up backups' })).toBeVisible()
  await expect(page.locator('main')).toContainText('Not backed up')
  await page.getByRole('button', { name: 'Back up all now' }).click()
  await expect(page.locator('main')).toContainText(
    '1 backup is being made. 1 database has no schedule, so it was left out.',
  )
  expect(calls).toMatchObject([
    { path: `${store}/backups`, body: { policy: 'daily' } },
  ])
})

test('backups that are only on their own server are pointed out', async ({
  page,
}) => {
  await workspace(page, {
    answers: two(detail({ archives: [archive('x', today)] })),
  })
  await page.goto('/backups')
  await expect(page.locator('main')).toContainText(
    'Cache is only kept on the server it runs on',
  )
  await expect(page.locator('main')).not.toContainText('Data is only kept')
})

test('the result of testing a place is shown next to it', async ({ page }) => {
  await workspace(page, {
    answers: answers({
      'POST /projects/shop/databases/destinations/s3/test': { id: 'job' },
      [`GET ${store}`]: detail({
        jobs: [
          {
            id: 'job',
            kind: 'test-destination',
            state: 'failed',
            created: today,
            log: 'Access denied',
          },
        ],
      }),
    }),
  })
  await page.goto('/backups?tab=places')
  await page.getByRole('button', { name: 'Test Hetzner S3' }).click()
  await expect(page.getByRole('alert')).toContainText('Access denied')
})

const kloud = {
  settings: {
    enabled: true,
    encrypted: true,
    time: '04:00',
    timezone: 'Europe/Amsterdam',
    keep: 14,
    servers: [],
    s3: { endpoint: 'https://s3.example.test', bucket: 'kloud' },
    next_run: day(-1),
  },
  problem: null,
  servers: [],
  backups: [
    {
      id: 'k',
      name: 'kloud.backup',
      state: 'complete',
      created: today,
      size: 2_000_000,
      error: null,
      rows: 1200,
      kept: true,
      encrypted: true,
      copies: [{ name: 'S3', state: 'complete', error: null }],
    },
  ],
}
test('copies of Kloud in S3 only stop after a question', async ({ page }) => {
  const { calls } = await workspace(page, {
    answers: { 'GET /kloud-backup': kloud },
  })
  await page.goto('/backups?tab=kloud')
  await page.getByRole('switch', { name: 'Also keep a copy in S3' }).click()
  const question = page.getByRole('alertdialog')
  await expect(question).toContainText('lost together')
  expect(calls).toEqual([])
  await question.getByRole('button', { name: 'Stop using S3' }).click()
  await expect
    .poll(() => calls)
    .toMatchObject([{ method: 'PUT', body: { s3: null, keep: 14 } }])
})

for (const width of [360, 1280])
  test(`databases and backups fit at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    const crashes: string[] = []
    page.on('pageerror', (error) => crashes.push(error.message))
    await workspace(page, {
      answers: {
        ...two(detail({ archives: [archive('x', today)] })),
        'GET /kloud-backup': kloud,
        [`GET ${store}/public`]: {
          public: {
            hostname: '203.0.113.9',
            port: 5433,
            sources: ['198.51.100.0/24'],
            open: true,
            error: null,
          },
        },
        [`GET ${s3}/configuration/${revision}`]: s3App(
          cloud,
          'web',
          password,
          'abc123',
          false,
        ),
        [`GET ${s3}/domains`]: [
          {
            id: 'd',
            config: { hostname: 's3.example.test', port: 9000, https: true },
          },
        ],
        [`GET ${s3}/s3`]: {
          buckets: [
            {
              name: 'photos-of-the-whole-family',
              bytes: 3e9,
              files: 12000,
              access: 'public',
              deleting: false,
            },
            {
              name: 'music',
              bytes: 2048,
              files: 2,
              access: 'private',
              deleting: false,
            },
          ],
          keys: [
            {
              id: 'AKEXAMPLE',
              name: 'My site',
              access: { write: true, buckets: ['music'] },
              custom: false,
            },
          ],
          disk: { free: 1e10, total: 4e10 },
        },
      },
    })
    await page.route(`**/api${store}/logs*`, (route) =>
      route.fulfill({
        contentType: 'text/event-stream',
        body: `data: ${JSON.stringify({
          entries: [
            { at: '2027-01-02T09:30:39Z', text: 'checkpoint starting: time' },
            {
              at: '2027-01-02T09:31:39Z',
              text: 'ERROR: relation does not exist',
            },
          ],
        })}\n\n`,
      }),
    )
    for (const path of [
      ...['', '?tab=connect', '?tab=backups', '?tab=logs', '?tab=settings'].map(
        (tab) => store + tab,
      ),
      ...['buckets', 'connect'].map(
        (tab) => `/projects/shop/applications/web?tab=${tab}`,
      ),
      ...['/backups', '/backups?tab=kloud', '/backups?tab=places'],
    ]) {
      await page.goto(path)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      await page.waitForTimeout(400)
      expect(crashes, path).toEqual([])
      expect(await fits(page), path).toBeLessThanOrEqual(0)
      if (process.env.SHOTS)
        await page.screenshot({
          path: `${process.env.SHOTS}/${width}-${path.replace(/\W+/g, '_').slice(-22)}.png`,
          fullPage: true,
        })
    }
  })
