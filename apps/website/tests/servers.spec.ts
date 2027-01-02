import { test, expect, type Page } from '@playwright/test'
import { cloud, home, space, workspace } from './fixtures/workspace'

const gb = 1024 ** 3
const now = () => new Date().toISOString()
const connector = (id: string, name: string, more: object = {}) => ({
  id,
  name,
  host: `${name.toLowerCase()}-host`,
  seen: now(),
  created_at: now(),
  stale: false,
  discovery: true,
  revoked: false,
  runs_kloud: id === cloud,
  capabilities: [
    ...['runtime', 'deploy', 'proxy', 'postgres', 'pm2', 'link-tls'],
    ...['link-pq', 'host-terminal'],
  ],
  public_addresses: {
    version: 1,
    ipv4: {
      address: id === cloud ? '203.0.113.10' : null,
      last_success: now(),
      checked_at: now(),
      status: id === cloud ? 'ready' : 'unknown',
      error: null,
    },
    ipv6: {
      address: null,
      last_success: null,
      checked_at: now(),
      status: 'unknown',
      error: null,
    },
  },
  dns_targets: {},
  private_addresses: ['10.0.0.2'],
  agent_status: {
    type: 'connector-status',
    version: '0.1.2',
    revision: 'def5678def5678',
    started_at: now(),
    updater: {
      configured: true,
      enabled: true,
      state: 'idle',
      checked_at: now(),
      completed_at: now(),
      error: null,
    },
  },
  ...more,
})
const usage = (disk: number) => ({
  cpu: 18,
  cores: 8,
  memory: 9.8 * gb,
  memory_total: 16 * gb,
  disk: disk * gb,
  disk_total: 240 * gb,
  rx: 2e6,
  tx: 3e6,
})
const metrics = () => ({
  step: 60,
  servers: [
    { id: cloud, name: 'Cloud', away: false, now: usage(106) },
    { id: home, name: 'Home', away: false, now: usage(230) },
  ],
  history: [cloud, home].flatMap((server, which) =>
    Array.from({ length: 40 }, (_, index) => ({
      server,
      at: new Date(Date.now() - (41 - index) * 60000).toISOString(),
      cpu: 15 + which * 20 + 5 * Math.sin(index / 4),
      memory: (9 + which * 2 + Math.sin(index / 6)) * gb,
      disk: (106 + which * 124) * gb,
      rx: 1e6 + which * 5e5,
      tx: 2e6,
    })),
  ),
  apps: [
    {
      id: `${cloud} app:shop/web`,
      name: 'Web',
      kind: 'Docker image',
      server: 'Cloud',
      app: { type: 'service', project: 'shop', slug: 'web' },
      cpu: 24,
      memory: gb,
      disk: 2 * gb,
      rx: 1000,
      tx: 1000,
    },
    {
      id: `${home} other:photos`,
      name: 'photos',
      kind: 'Not managed by Kloud',
      server: 'Home',
      app: null,
      cpu: 80,
      memory: gb / 2,
      disk: null,
      rx: 1000,
      tx: 1000,
    },
  ],
})
const container = (
  index: string,
  name: string,
  more: object = {},
  data: object = {},
) => ({
  connector_id: cloud,
  connector_name: 'Cloud',
  host: 'cloud-host',
  seen: now(),
  stale: false,
  container_id: index.repeat(64),
  project: null,
  application: null,
  assignment: null,
  ...more,
  data: {
    name,
    image: 'nginx:stable',
    state: 'running',
    cpu: 3,
    memory: 200e6,
    memoryLimit: null,
    ...data,
  },
})
const worker = (id: number, name: string, more: object = {}) => ({
  id,
  name,
  namespace: 'default',
  status: 'online',
  mode: 'fork_mode',
  pid: 100 + id,
  uptime: Date.now() - 3600e3,
  restarts: 2,
  cpu: 1.5,
  memory: 90e6,
  ...more,
})
const pm2 = (id: string, name: string, workers: object[]) => ({
  id: `80000000-0000-4000-8000-00000000000${id}`,
  connector_id: cloud,
  connector_name: 'Cloud',
  host: 'cloud-host',
  name,
  namespace: 'default',
  project_slug: null,
  workers,
  present: true,
  stale: false,
  seen: now(),
})
const volume = (name: string, size: number, more: object = {}) => ({
  server: cloud,
  name,
  size: size * gb,
  share: (size / 240) * 100,
  over: false,
  state: 'unused',
  used_by: [],
  last: { app: 'Old shop', project: null },
  can_delete: true,
  ...more,
})
const storage = {
  servers: [
    {
      id: cloud,
      name: 'Cloud',
      measured: now(),
      stale: false,
      used: 106 * gb,
      total: 240 * gb,
    },
  ],
  volumes: [
    volume('web-files', 12, {
      state: 'used',
      can_delete: false,
      used_by: [
        {
          name: 'Web',
          foreign: false,
          app: { type: 'service', project: 'shop', slug: 'web' },
          container: 'kloud-shop-web',
          running: true,
        },
      ],
    }),
    volume('old-files', 30),
    volume('older-files', 10),
    volume('moved-files', 5, { state: 'kept', can_delete: false }),
  ],
  folders: [],
  everything: true,
  deleted: [],
}
const servers = (page: Page, more: Record<string, unknown> = {}) =>
  workspace(page, {
    answers: {
      'GET /connectors': [connector(cloud, 'Cloud'), connector(home, 'Home')],
      [`GET /connectors/${cloud}`]: connector(cloud, 'Cloud'),
      [`GET /connectors/${home}`]: connector(home, 'Home'),
      'GET /metrics': metrics(),
      'GET /storage': storage,
      [`GET /connectors/${cloud}/volumes`]: { total: 240 * gb, limit: 20 },
      [`GET /connectors/${cloud}/ssh`]: { access: null },
      [`GET /connectors/${cloud}/containers`]: [
        container('a', 'kloud-shop-web', {
          project: 'shop',
          application: 'web',
          assignment: 'label',
        }),
        container(
          'b',
          'photos',
          {},
          { ports: [{ port: 80, published: 9000 }] },
        ),
        container('c', 'old-blog', {}, { state: 'exited', memory: null }),
        container('d', 'kloud-postgres-1', {}, { image: 'postgres:17' }),
      ],
      [`GET /connectors/${cloud}/pm2`]: [
        pm2('1', 'admin', [worker(0, 'admin')]),
        pm2('2', 'price-sync', [
          worker(1, 'price-sync', { status: 'errored', restarts: 38 }),
        ]),
      ],
      ...more,
    },
  })

test('servers show how full they are, and which one has room', async ({
  page,
}) => {
  await servers(page)
  await page.goto('/servers')
  const main = page.locator('main')
  await expect(main).toContainText('2 connected.')
  await expect(main).toContainText('3 apps, and Kloud itself')
  await expect(
    page.getByRole('meter', { name: 'Memory' }).first(),
  ).toHaveAttribute('aria-valuetext', '9.8 of 16.0 GiB')
  // 230 of 240 is used.
  await expect(main).toContainText('Storage is filling up')
  const room = page.getByRole('table', { name: 'Room for more' })
  await expect(room).toContainText('203.0.113.10')
  await expect(room).toContainText('No public address known')
  await page.getByRole('link', { name: 'Connect a server' }).click()
  await expect(
    page.getByRole('heading', { level: 1, name: 'Connect a server' }),
  ).toBeVisible()
  await page
    .getByRole('button', { name: 'Run a command yourself instead' })
    .click()
  await expect(page.getByRole('dialog').getByLabel('Name')).toBeVisible()
})

test('a friend sees their servers without what those use', async ({ page }) => {
  await workspace(page, {
    friend: true,
    answers: {
      'GET /connectors': [connector(cloud, 'Cloud')],
      'GET /metrics': { step: 60, servers: null, history: [], apps: [] },
    },
  })
  await page.goto('/servers')
  await expect(page.locator('main')).toContainText('1 connected.')
  await expect(page.getByRole('meter')).toHaveCount(0)
  await expect(page.getByText('Connect a server')).toHaveCount(0)
})

test('the name of a server opens a list of the others', async ({ page }) => {
  await servers(page)
  await page.goto(`/servers/${cloud}?tab=settings`)
  await page.getByRole('button', { name: 'Cloud', exact: true }).click()
  await page.getByRole('option', { name: 'Home' }).click()
  await expect(page).toHaveURL(new RegExp(`/servers/${home}\\?tab=settings`))
})

test('a server shows its apps, and everything else as one row', async ({
  page,
}) => {
  await servers(page)
  await page.goto(`/servers/${home}`)
  await expect(
    page.getByRole('img', { name: /^Memory, now .*Processor, now/ }),
  ).toBeVisible()
  const here = page.getByRole('table', { name: 'Apps here' })
  await expect(here).toContainText('Other containers')
  // 80% of one core, on a server with eight.
  await expect(here).toContainText('10%')
  await page.goto(`/servers/${cloud}`)
  await expect(here.getByRole('link', { name: 'Web' })).toBeVisible()
  await expect(page.locator('main')).toContainText('TLS, post-quantum')
})

test('a container without a project can be given to one', async ({ page }) => {
  const { calls } = await servers(page, {
    'GET /admin/containers/projects': [{ slug: 'shop', name: 'Shop' }],
  })
  await page.goto(`/servers/${cloud}?tab=containers`)
  const main = page.locator('main')
  await expect(main).toContainText('open on port 9000')
  // Two of them are not in Kloud. Its own database is not offered.
  await expect(
    page.getByRole('button', { name: /^Give it to a project/ }),
  ).toHaveCount(2)
  await page.getByRole('radio', { name: 'Stopped' }).click()
  await expect(main).toContainText('old-blog')
  await expect(main).not.toContainText('photos')
  await page.getByRole('radio', { name: 'All' }).click()
  await page.getByLabel('Find a container or image').fill('photos')
  await page
    .getByRole('button', { name: 'Give it to a project for photos' })
    .click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('combobox', { name: 'Project' }).click()
  await page.getByRole('option', { name: 'Shop' }).click()
  await dialog.getByLabel('Application slug').fill('photos')
  await dialog.getByRole('button', { name: 'Assign', exact: true }).click()
  await expect
    .poll(() => calls)
    .toEqual([
      {
        method: 'PUT',
        path: `/admin/containers/${cloud}/${'b'.repeat(64)}`,
        body: { project: 'shop', application: 'photos' },
      },
    ])
})

test('an app of PM2 that keeps crashing shows its last lines', async ({
  page,
}) => {
  const id = '80000000-0000-4000-8000-000000000001'
  const { calls } = await servers(page, {
    [`POST /connectors/${cloud}/pm2/${id}/operation`]: {
      results: [{ id: 0, ok: true }],
    },
  })
  await page.route('**/pm2/*/logs?stream=stderr', (route) =>
    route.fulfill({
      contentType: 'text/event-stream',
      body: `data: ${JSON.stringify({ output: 'Error: no such price\n', unavailable: false })}\n\n`,
    }),
  )
  await page.goto(`/servers/${cloud}?tab=pm2`)
  const list = page.getByRole('table', { name: 'Apps of PM2' })
  await expect(list).toContainText('Keeps crashing')
  await expect(list).toContainText('38 times')
  await expect(
    page.getByRole('heading', { name: 'Last lines of price-sync' }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Restart admin' }).click()
  await expect.poll(() => calls.at(-1)?.body).toEqual({ action: 'restart' })
})

test('the settings of a server change addresses and hidden containers', async ({
  page,
}) => {
  const { calls } = await servers(page, {
    'GET /spaces': {
      can_manage: true,
      spaces: [
        {
          id: space,
          name: 'Family',
          limits: { trusted: true, admin: true, servers: [cloud], domains: [] },
          servers: [],
          used: { memory_mb: 0, cpus: 0 },
          members: [{ id: '1', name: 'Robin' }],
          projects: [],
        },
      ],
    },
  })
  await page.goto(`/servers/${cloud}?tab=settings`)
  await expect(page.locator('main')).toContainText('Robin')
  await page
    .getByRole('switch', { name: 'Show containers Kloud did not deploy' })
    .click()
  await expect
    .poll(() => calls.at(-1))
    .toEqual({
      method: 'PUT',
      path: `/admin/connectors/${cloud}`,
      body: { discovery: false, revoked: false },
    })
  await page.getByRole('button', { name: 'Set another' }).click()
  await page.getByLabel('Public IPv4').fill('203.0.113.20')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect
    .poll(() => calls.at(-1))
    .toEqual({
      method: 'PUT',
      path: `/connectors/${cloud}/addresses`,
      body: {
        dns_targets: { ipv4: '203.0.113.20', ipv6: null },
        private_addresses: ['10.0.0.2'],
      },
    })
})

test('a server is removed only after a question', async ({ page }) => {
  const { calls } = await servers(page)
  await page.goto(`/servers/${cloud}`)
  await page.getByRole('button', { name: 'More actions' }).click()
  await page.getByRole('menuitem', { name: 'Remove this server' }).click()
  const question = page.getByRole('alertdialog')
  await expect(question).toContainText('Remove Cloud?')
  expect(calls).toEqual([])
  await question.getByRole('button', { name: 'Remove server' }).click()
  await expect(page).toHaveURL(/\/servers$/)
  expect(calls).toEqual([
    {
      method: 'PUT',
      path: `/admin/connectors/${cloud}`,
      body: { discovery: true, revoked: true },
    },
  ])
})

test('only the chosen volumes that nothing uses are deleted', async ({
  page,
}) => {
  const { calls } = await servers(page)
  await page.goto('/storage')
  const unused = page.getByRole('table', { name: 'Used by nothing' })
  await expect(unused).toContainText('moved-files')
  await expect(
    page.getByRole('checkbox', { name: 'Select moved-files' }),
  ).toHaveCount(0)
  const remove = page.getByRole('button', { name: /^Delete selected/ })
  await expect(remove).toBeDisabled()
  await page.getByRole('checkbox', { name: 'Select old-files' }).click()
  await page.getByRole('checkbox', { name: 'Select older-files' }).click()
  // A volume that the filter hides is not deleted along.
  await page.getByLabel('Filter volumes').fill('older')
  await remove.click()
  const question = page.getByRole('alertdialog')
  await expect(question).toContainText('older-files')
  await expect(question).not.toContainText('old-files')
  await question.getByRole('button', { name: 'Delete for good' }).click()
  await expect
    .poll(() => calls)
    .toEqual([
      {
        method: 'POST',
        path: '/storage/delete',
        body: { server: cloud, name: 'older-files' },
      },
    ])
})

test('metrics draw a line for every server, or for one', async ({ page }) => {
  await servers(page)
  await page.goto('/metrics')
  const memory = page.getByRole('img', { name: /GiB, at most/ }).first()
  await expect(memory).toHaveAttribute('aria-label', /Cloud, now .*Home, now/)
  const most = page.getByRole('table')
  await expect(most.locator('tbody tr').first()).toContainText('Web')
  await page.getByRole('radio', { name: 'Processor' }).click()
  await expect(most.locator('tbody tr').first()).toContainText('photos')
  await page.getByRole('combobox', { name: 'Server' }).click()
  await page.getByRole('option', { name: 'Home' }).click()
  await expect(memory).toHaveAttribute('aria-label', /^Home, now/)
  await expect(most).not.toContainText('Web')
})

for (const width of [360, 1280])
  test(`the pages of servers fit at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await servers(page)
    const crashes: string[] = []
    page.on('pageerror', (error) => crashes.push(error.message))
    for (const path of [
      ...['/servers', '/servers/add', '/storage', '/metrics'],
      ...[
        '',
        '?tab=containers',
        '?tab=pm2',
        '?tab=storage',
        '?tab=settings',
      ].map((tab) => `/servers/${cloud}${tab}`),
    ]) {
      await page.goto(path)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      await page.waitForTimeout(400)
      expect(crashes, path).toEqual([])
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        ),
        path,
      ).toBeLessThanOrEqual(0)
      if (process.env.SHOTS)
        await page.screenshot({
          path: `${process.env.SHOTS}/${width}${path.replaceAll(/[/?=]/g, '_')}.png`,
          fullPage: true,
        })
    }
  })
