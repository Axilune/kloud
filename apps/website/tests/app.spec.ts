import { expect, test, type Page } from '@playwright/test'
import { app, cloud, revision, workspace } from './fixtures/workspace'

/** One app in the new design: what its tabs show, and how they save. */
const service = '/projects/shop/services/web'
const page_ = '/projects/shop/applications/web'
const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60000).toISOString()
const id = (n: number) => `60000000-0000-4000-8000-00000000000${n}`
const commit = (n: number) => String(n).repeat(40)
const steps = (failed?: string) =>
  ['fetch', 'build', 'start', 'check', 'switch'].map((name) => ({
    name,
    state: name === failed ? 'failed' : 'done',
    title: name === 'switch' ? 'Send visitors to it' : name,
    seconds: 12,
  }))
const run = (n: number, status: string, minutes: number, more = {}) => ({
  id: id(n),
  revision,
  status,
  commit: commit(n),
  commit_url: null,
  created: ago(minutes),
  started: ago(minutes),
  finished: ago(minutes - 1),
  log: '',
  artifacts: status === 'succeeded' ? { image: 'sha256:a' } : null,
  steps: steps(status === 'failed' ? 'build' : undefined),
  reason: null,
  cancellable: false,
  cancelling: false,
  ...more,
})
const runs = [
  run(1, 'succeeded', 20),
  run(2, 'failed', 60 * 30, { reason: 'The build failed' }),
  run(3, 'skipped', 60 * 50),
  run(4, 'succeeded', 60 * 90),
]
const told = [
  ['Show gift cards in the cart', 'Mara'],
  ['Try the new font', 'Jonas'],
  ['Change the readme', 'Mara'],
  ['Faster product pages', 'Jonas'],
].map(([message, actor], i) => ({
  ...runs[i],
  message,
  actor,
  manual: true,
  service: 'web',
  project: 'shop',
  result: runs[i]!.status,
}))
const github = {
  connector_id: cloud,
  source: {
    type: 'github',
    config: {
      connector_id: cloud,
      container_name: 'web',
      kind: 'dockerfile',
      build_file: 'Dockerfile',
      repository: 'team/web',
      branch: 'main',
      connection_id: revision,
      context: '.',
      watch_paths: ['apps/web/**'],
    },
  },
  runtime: {
    environment: { PORT: '********', TOKEN: '********' },
    ports: [],
    volumes: [{ source: 'uploads', target: '/data', readOnly: false }],
    networks: [],
    restart: 'unless-stopped',
    memoryMb: 512,
  },
  deployment: {
    strategy: 'blue-green',
    readiness: { http: { port: 3000, path: '/health' } },
    drainSeconds: 10,
    stopGraceSeconds: 10,
    compatibilityReviewed: true,
  },
}
const route = {
  id: id(7),
  connector_id: cloud,
  config: { hostname: 'shop.example.com', path: '/', port: 3000, https: true },
  certificate: { source: 'acme', expires: ago(-60 * 24 * 70) },
  certificate_state: 'ready',
  dns_status: { A: { status: 'ready', address: '203.0.113.10' } },
  desired: 2,
  applied: 2,
  error: null,
}
const history = (more = {}) => ({
  compose_targets: {},
  revisions: [{ id: revision, created: ago(20) }],
  runs,
  can_reveal: false,
  needs_deployment: false,
  ...more,
})
const answers = (more: Record<string, unknown> = {}) => ({
  'GET /apps': {
    can_create_project: true,
    spaces: [],
    projects: [
      {
        slug: 'shop',
        name: 'Shop',
        standalone: false,
        space: null,
        can_manage: true,
      },
    ],
    apps: [
      app('web', 'Web', {
        kind: 'GitHub',
        memory: 430_000_000,
        memory_limit: 1_073_741_824,
        trend: [380, 390, 400, 420, 430].map((mb) => mb * 1e6),
        cpu: 3.1,
        volumes: [
          { name: 'uploads', size: 4e9, share: 12, limit: 80, over: false },
        ],
        addresses: [
          { label: 'shop.example.com', url: 'https://shop.example.com' },
        ],
      }),
    ],
  },
  'GET /deployments': { deployments: told, more: false, servers: [] },
  'GET /projects/shop/applications/web/deployment': {
    webhook_mode: 'repository',
    webhook_error: null,
    webhook_checked: ago(5),
    webhook_seen: ago(20),
    auto_deploy: true,
    config: { enabled: true, branch: 'main' },
  },
  'GET /projects/shop/containers': [],
  'GET /projects/shop/dns': { zones: [] },
  [`GET ${service}/configuration`]: history(),
  [`GET ${service}/configuration/${revision}`]: github,
  [`GET ${service}/domains`]: [route],
  ...more,
})
const narrow = async (page: Page) =>
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true)

test('the overview tells what runs and what to look after', async ({
  page,
}) => {
  await workspace(page, { answers: answers() })
  await page.goto(page_)
  const main = page.getByRole('main')
  await expect(
    main.getByText('Show gift cards in the cart').last(),
  ).toBeVisible()
  await expect(main.getByText('by Mara').first()).toBeVisible()
  await expect(main.getByText('3.1% now')).toBeVisible()
  await expect(main.getByText('Deploys without downtime')).toBeVisible()
  await expect(main.getByText(/Certificate renews by itself/)).toBeVisible()
  await expect(main.getByText('No memory warning is set')).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await narrow(page)
  const deployed = page.waitForRequest(
    (request) =>
      request.url().endsWith('/rollback') || request.method() === 'POST',
  )
  await page
    .getByRole('button', { name: 'Go back to the version before' })
    .click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Go back' })
    .click()
  expect((await deployed).method()).toBe('POST')
})

test('deployments are grouped by day, and can be searched', async ({
  page,
}) => {
  await workspace(page, { answers: answers() })
  await page.goto(`${page_}?tab=deployments`)
  await expect(page.getByText('Build failed')).toBeVisible()
  await expect(page.getByText('Nothing changed in its folders')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Earlier' })).toBeVisible()
  await page.getByRole('radio', { name: 'Failed' }).click()
  await expect(page.getByText('Try the new font')).toBeVisible()
  await expect(page.getByText('Faster product pages')).toHaveCount(0)
  await page.getByRole('radio', { name: 'All' }).click()
  await page.getByLabel('Find a commit or person').fill('mara')
  await expect(page.getByText('Change the readme')).toBeVisible()
  await expect(page.getByText('Faster product pages')).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 844 })
  await narrow(page)
})

test('a domain shows each step until visitors arrive', async ({ page }) => {
  await workspace(page, { answers: answers() })
  await page.goto(`${page_}?tab=domains`)
  await expect(page.getByText('Points at 203.0.113.10')).toBeVisible()
  await expect(page.getByText(/^Renews by itself before/)).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Add login of shop.example.com' }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Add a domain' }).click()
  await expect(page.getByLabel('Port of the app')).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await narrow(page)
})

test('changes of all settings are saved together, or discarded', async ({
  page,
}) => {
  const saved: Record<string, any>[] = []
  await workspace(page, {
    answers: answers({
      [`PUT ${service}/configuration`]: { id: revision },
    }),
  })
  page.on('request', (request) => {
    if (request.method() === 'PUT') saved.push(request.postDataJSON())
  })
  await page.goto(`${page_}?tab=settings`)
  const bar = page.getByRole('region', { name: 'Changes that are not saved' })
  const memory = page.getByLabel('Memory limit (MB)')
  await expect(memory).toHaveValue('512')
  await expect(bar).toHaveCount(0)
  await memory.fill('1024')
  await expect(bar).toContainText('1 change not saved')
  await expect(bar).toContainText('from 512 MB to 1024 MB')
  // Back to what it was is no change.
  await memory.fill('512')
  await expect(bar).toHaveCount(0)
  await memory.fill('2048')
  await bar.getByRole('button', { name: 'Discard' }).click()
  await expect(memory).toHaveValue('512')
  await expect(bar).toHaveCount(0)

  await memory.fill('1024')
  await page.getByRole('main').getByRole('link', { name: 'Storage' }).click()
  await page.getByRole('button', { name: 'Keep another folder' }).click()
  await page.getByLabel('Folder in the app').fill('/cache')
  await expect(bar).toContainText('2 changes not saved')
  await page.setViewportSize({ width: 390, height: 844 })
  await narrow(page)
  await bar.getByRole('button', { name: 'Save for later' }).click()
  await expect(
    page.getByRole('region', { name: 'Saved changes' }),
  ).toBeVisible()
  expect(saved).toHaveLength(1)
  expect(saved[0]!.config.runtime.memoryMb).toBe(1024)
  expect(saved[0]!.config.runtime.volumes).toHaveLength(2)
})

const files = [
  { path: 'index.html', size: 2000, updated: ago(5) },
  { path: 'style.css', size: 900, updated: ago(90) },
  { path: 'img/a.png', size: 5000, updated: ago(90) },
  { path: 'img/b.png', size: 5000, updated: ago(5) },
]
const site = answers({
  [`GET ${service}/configuration/${revision}`]: {
    ...github,
    source: { type: 'static', release_id: id(8), single_page: false },
    runtime: { ...github.runtime, environment: {}, volumes: [] },
    deployment: undefined,
  },
  [`GET ${service}/files`]: {
    files,
    bytes: 12900,
  },
})
test('the files of a site are compared with the live one', async ({ page }) => {
  await workspace(page, { answers: site })
  await page.goto(`${page_}?tab=files`)
  await expect(page.getByText('2 files changed')).toBeVisible()
  await expect(page.getByText('a.png')).toHaveCount(0)
  await page.getByRole('button', { name: 'img', exact: true }).click()
  await expect(page.getByText('a.png')).toBeVisible()
  await page.getByLabel('Find a file').fill('style')
  await expect(page.getByText('style.css')).toBeVisible()
  await expect(page.getByText('index.html', { exact: true })).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 844 })
  await narrow(page)
})
