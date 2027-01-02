import { expect, test, type Page } from '@playwright/test'
import { app, cloud, home, workspace } from './fixtures/workspace'

/** Every page of this group works without scrolling sideways on a phone. */
async function fits(page: Page) {
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0)
}
const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60000).toISOString()
const id = (n: number) => `60000000-0000-4000-8000-00000000000${n}`
const run = (n: number, more: object = {}) => ({
  id: id(n),
  kind: 'run',
  project: 'shop',
  service: 'web',
  name: 'Web',
  project_name: 'Shop',
  standalone: false,
  space: null,
  server: cloud,
  server_name: 'Cloud',
  status: 'succeeded',
  created: ago(n * 10),
  started: ago(n * 10),
  finished: ago(n * 10 - 1),
  commit: `${n}`.repeat(40),
  commit_url: `https://git.example.test/me/web/commit/${n}`,
  message: `Change ${n}`,
  manual: false,
  actor: 'owner',
  can_deploy: true,
  cancellable: false,
  cancelling: false,
  ...more,
})
const step = (name: string, title: string, state: string, seconds = 2) => ({
  name,
  title,
  state,
  seconds: state === 'waiting' ? null : seconds,
})

test('what deploys now comes first, and what waits can be taken out', async ({
  page,
}) => {
  const running = {
    ...run(1, { status: 'running', finished: null, cancellable: true }),
    steps: [
      step('fetch', 'Get the files', 'done'),
      step('build', 'Build', 'active', 31),
      step('start', 'Start the new version', 'waiting'),
    ],
    ended: null,
  }
  const waiting = {
    ...run(2, {
      status: 'queued',
      service: 'worker',
      name: 'Worker',
      started: null,
      finished: null,
      cancellable: true,
    }),
    steps: [],
    ended: null,
  }
  const { calls } = await workspace(page, {
    answers: {
      'GET /deployments/now': [running, waiting],
      'GET /deployments': {
        deployments: [
          running,
          waiting,
          run(3),
          run(4, { status: 'failed', message: 'Upgrade the queue' }),
        ],
        more: false,
        servers: [],
      },
    },
  })
  await page.goto('/deployments')
  const main = page.locator('main')
  await expect(main).toContainText('Web on Cloud')
  await expect(main).toContainText('Next on Cloud: Worker')
  // Those that run are not in the list of what ended.
  await expect(main.getByRole('row')).toHaveCount(3)
  await main.getByLabel('Find an app, commit or person').fill('queue')
  await expect(main.getByRole('row')).toHaveCount(2)
  await expect(main.getByRole('row').nth(1)).toContainText('Failed')
  await main.getByRole('button', { name: 'Remove Worker' }).click()
  await expect
    .poll(() => calls)
    .toEqual([
      {
        method: 'POST',
        path: `/projects/shop/services/worker/runs/${id(2)}/cancel`,
        body: {},
      },
    ])
  await page.setViewportSize({ width: 375, height: 812 })
  await fits(page)
})

test('a failed deployment says why, and shows the end of its log first', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const log = [
    ...Array.from({ length: 40 }, (_, n) => `Step ${n + 1}`),
    'npm warn deprecated inflight',
    'npm error code ETARGET',
  ].join('\n')
  const detail = {
    revision: id(9),
    kept: true,
    latest: id(9),
    live: id(5),
    reason: null,
    steps: [],
    log: '',
  }
  await workspace(page, {
    answers: {
      [`GET /deployments/${id(4)}`]: {
        ...run(4, { status: 'failed' }),
        ...detail,
        reason: 'npm error code ETARGET',
        log,
        steps: [
          step('fetch', 'Get the files', 'done'),
          step('build', 'Build', 'failed', 19),
        ],
      },
      [`GET /deployments/${id(5)}`]: {
        ...run(5, { message: 'Retry failed mails' }),
        ...detail,
      },
    },
  })
  await page.goto(`/deployments/${id(4)}`)
  const main = page.locator('main')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Change 4')
  await expect(main).toContainText('Stopped after 19 s')
  await expect(main).toContainText('Still live')
  await expect(
    main.getByRole('link', { name: 'Retry failed mails' }),
  ).toBeVisible()
  const text = page.getByRole('region', { name: 'Deployment log' })
  await expect(text).toContainText('npm error code ETARGET')
  await expect(text.getByText('Step 1', { exact: true })).toHaveCount(0)
  await page.getByRole('radio', { name: 'Whole log' }).click()
  await expect(text.getByText('Step 1', { exact: true })).toHaveCount(1)
  await page.getByLabel('Find in the log').fill('warn')
  await expect(text).toHaveText(/^41npm warn deprecated inflight$/)
  await page.getByRole('button', { name: 'Copy for your AI agent' }).click()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  expect(copied).toContain('Reason: npm error code ETARGET')
  expect(copied).toContain('Step 40')
  await page.setViewportSize({ width: 375, height: 812 })
  await fits(page)
})

const zone = '90000000-0000-4000-8000-000000000001'
const provider = '90000000-0000-4000-8000-000000000003'
const route = '90000000-0000-4000-8000-000000000004'
const details = {
  id: route,
  connector_id: cloud,
  target_connector: null,
  config: {
    hostname: 'shop.example.com',
    path: '/',
    port: 3000,
    container: 'web',
    https: true,
    redirect: true,
  },
  certificate_state: 'ready',
  certificate: {
    source: 'automatic',
    expires: '2027-03-18T00:00:00Z',
    issuer: "Let's Encrypt",
    error: null,
  },
  uploaded: null,
  gate: null,
  wildcard: null,
  dns_status: { A: { status: 'configured', address: '198.51.100.7' } },
  desired: 'a',
  applied: 'a',
  error: null,
}
const everything = ['read', 'create', 'update', 'delete']
const rule = { kind: 'zone', target: null, types: ['A'], actions: everything }
const domains = () => ({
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
        can_create: true,
        owned: true,
      },
    ],
    apps: [
      app('web', 'Web', {
        addresses: [
          { label: 'shop.example.com', url: 'https://shop.example.com/' },
        ],
      }),
      app('worker', 'Worker', {
        addresses: [{ label: 'jobs.test', url: 'http://jobs.test/' }],
      }),
    ],
  },
  'GET /projects/shop/hosts': [
    {
      id: cloud,
      name: 'Cloud',
      capabilities: ['proxy'],
      dns_targets: { ipv4: '203.0.113.24' },
    },
  ],
  'GET /projects/shop/services/web/domains': [details],
  'GET /projects/shop/dns': {
    can_manage_providers: true,
    zones: [
      {
        id: zone,
        name: 'example.com',
        provider_name: 'Cloudflare',
        origin: 'server',
      },
    ],
  },
  [`GET /projects/shop/dns/zones/${zone}/records`]: {
    creation_scopes: [rule],
    records: [
      {
        id: 'one',
        type: 'A',
        name: 'shop.example.com',
        content: '198.51.100.7',
        ttl: 1,
        proxied: false,
        comment: null,
        tags: [],
        settings: {},
        actions: everything,
      },
      {
        id: 'two',
        type: 'TXT',
        name: 'example.com',
        content: 'v=spf1 ~all',
        ttl: 300,
        actions: everything,
      },
    ],
  },
  'GET /admin/dns/projects': [
    { slug: 'shop', name: 'Shop' },
    { slug: 'lab', name: 'Lab' },
  ],
  'GET /admin/dns/providers': [{ id: provider }],
  [`GET /admin/dns/providers/${provider}/zones`]: [
    {
      id: zone,
      name: 'example.com',
      delegations: [
        {
          project: 'shop',
          rules: [{ ...rule, kind: 'subtree', target: 'sam.example.com' }],
        },
      ],
    },
  ],
})

test('an address that points elsewhere is fixed with one change', async ({
  page,
}) => {
  const { calls } = await workspace(page, { answers: domains() })
  await page.goto('/domains')
  const main = page.locator('main')
  await expect(main).toContainText('shop.example.com points somewhere else')
  await expect(main.getByRole('heading', { name: 'example.com' })).toBeVisible()
  await expect(
    main.getByRole('row').filter({ hasText: 'shop.example.com' }),
  ).toContainText('Points elsewhere')
  // Nothing is known about this one but its address.
  await expect(
    main.getByRole('heading', { name: 'Other addresses' }),
  ).toBeVisible()
  await main.getByRole('link', { name: 'Fix the record' }).click()
  const fix = page.getByRole('group', { name: 'Change shop.example.com' })
  await expect(fix).toContainText('203.0.113.24')
  await fix.getByRole('button', { name: 'Change the record' }).click()
  await expect
    .poll(() => calls)
    .toEqual([
      {
        method: 'PUT',
        path: `/projects/shop/dns/zones/${zone}/records/one`,
        body: {
          type: 'A',
          name: 'shop.example.com',
          content: '203.0.113.24',
          ttl: 1,
          proxied: false,
          tags: [],
          settings: {},
        },
      },
      {
        method: 'POST',
        path: `/projects/shop/services/web/domains/${route}/dns`,
        body: { zone, type: 'A', address: '203.0.113.24' },
      },
    ])
})

test('DNS records say which app uses them, and who may change them', async ({
  page,
}) => {
  await workspace(page, { answers: domains() })
  await page.goto('/domains?tab=records')
  const main = page.locator('main')
  await expect(
    main.getByRole('row').filter({ hasText: '198.51.100.7' }),
  ).toContainText('Web, wrong')
  await main.getByRole('button', { name: 'Leave it' }).click()
  await expect(page.getByRole('group', { name: /^Change shop/ })).toHaveCount(0)
  await main.getByRole('radio', { name: 'Others' }).click()
  await expect(main.getByRole('row')).toHaveCount(2)
  await expect(main).toContainText('v=spf1')
  await expect(main).toContainText('sam.example.com and names below it')
  await main.getByRole('button', { name: 'Change what Shop may do' }).click()
  await expect(page.getByRole('dialog')).toContainText('What Shop may change')
  await page.keyboard.press('Escape')
  await main.getByRole('button', { name: 'Add a record' }).click()
  await expect(page.getByRole('dialog')).toContainText('Add a DNS record')
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 375, height: 812 })
  await fits(page)
})

test('sharing a wildcard domain is stopped for one space', async ({ page }) => {
  const wildcard = '90000000-0000-4000-8000-000000000005'
  const spaces = [
    { id: '30000000-0000-4000-8000-000000000001', name: 'Sam' },
    { id: '30000000-0000-4000-8000-000000000002', name: 'Priya' },
  ]
  const { calls } = await workspace(page, {
    answers: {
      'GET /wildcards': {
        wildcards: [
          {
            id: wildcard,
            name: 'apps.example.com',
            connector_id: cloud,
            server: 'Cloud',
            zone_id: zone,
            uploaded: false,
            issuer: "Let's Encrypt",
            expires: '2027-02-26T00:00:00Z',
            error: null,
            ready: true,
            used: 2,
            spaces: spaces.map((item) => item.id),
          },
        ],
        servers: [
          { id: cloud, name: 'Cloud', able: true, address: '203.0.113.10' },
        ],
        zones: [],
        spaces,
      },
    },
  })
  await page.goto('/domains?tab=wildcards')
  await page.getByRole('button', { name: 'Stop sharing with Sam' }).click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Stop sharing' })
    .click()
  await expect
    .poll(() => calls)
    .toEqual([
      {
        method: 'PUT',
        path: `/wildcards/${wildcard}/spaces`,
        body: { spaces: [spaces[1]!.id] },
      },
    ])
  await page.setViewportSize({ width: 375, height: 812 })
  await fits(page)
})

const node = (id: string, name: string, more: object = {}) => ({
  id,
  name,
  host: null,
  supported: true,
  proxy: true,
  online: true,
  suggested: null,
  dns_address: null,
  enabled: true,
  address: '10.90.0.1',
  endpoint: null,
  visitors: false,
  error: null,
  reporting: true,
  connected: [],
  post_quantum: true,
  ...more,
})
const device = '90000000-0000-4000-8000-000000000006'
const service = '90000000-0000-4000-8000-000000000007'
const game = '90000000-0000-4000-8000-000000000008'
const nas = '90000000-0000-4000-8000-000000000009'
const mesh = () => {
  const tunnel = {
    connector_id: home,
    entry_connector: cloud,
    public_address: '203.0.113.5',
    error: null,
    reporting: true,
    open: true,
    certificate: null,
    certificate_details: null,
    uploaded: null,
    gate: null,
  }
  return {
    'GET /mesh': {
      nodes: [
        node(cloud, 'Cloud', {
          endpoint: '203.0.113.5:51820',
          connected: ['Home'],
        }),
        node(home, 'Home', { address: '10.90.0.2', connected: ['Cloud'] }),
      ],
      containers: [],
      zones: [],
      devices: [
        {
          id: device,
          name: 'Laptop',
          address: '10.90.1.2',
          entry_connector: cloud,
          seen: null,
          post_quantum: true,
        },
      ],
      services: [
        {
          id: service,
          name: 'Events',
          port: 8123,
          address: '10.90.0.2:8123',
          connector_id: home,
          target: { kind: 'container', container: 'events', port: 8123 },
          error: null,
        },
      ],
      tunnels: [
        {
          ...tunnel,
          id: game,
          name: 'Game',
          target: { kind: 'container', container: 'game', port: 25565 },
          entry: {
            kind: 'port',
            protocol: 'tcp',
            port: 25565,
            proxy_protocol: false,
            sources: ['203.0.113.64/28'],
          },
        },
        {
          ...tunnel,
          id: nas,
          name: 'NAS',
          target: { kind: 'address', host: '192.168.1.20', port: 5000 },
          entry: { kind: 'domain', hostname: 'nas.example.com', https: true },
          gate: { logins: ['sam'], open: [] },
        },
      ],
    },
    'GET /found-containers': {
      servers: [],
      containers: [
        {
          connector_id: cloud,
          server: 'Cloud',
          id: 'c1',
          name: 'old-portainer',
          image: 'portainer',
          state: 'running',
          tunnels: [],
          suggested_port: 9000,
        },
      ],
    },
  }
}

test('public access shows who can use what, and closes it', async ({
  page,
}) => {
  const { calls } = await workspace(page, { answers: mesh() })
  await page.goto('/public-access')
  const main = page.locator('main')
  const row = main.getByRole('row').filter({ hasText: 'Cloud, port 25565' })
  await expect(row).toContainText('Only 203.0.113.64/28')
  await expect(row).toContainText('through the private network')
  await expect(
    main.getByRole('row').filter({ hasText: 'nas.example.com' }),
  ).toContainText('Visitors need one login')
  await main.getByRole('button', { name: 'Actions for NAS' }).click()
  await page.getByRole('menuitem', { name: 'Login' }).click()
  await expect(page.getByRole('dialog')).toContainText('nas.example.com')
  await page.keyboard.press('Escape')
  await main
    .getByRole('button', { name: 'Open old-portainer to the internet' })
    .click()
  await expect(
    page.getByRole('dialog').getByLabel('Name', { exact: true }),
  ).toHaveValue('old-portainer')
  await page.keyboard.press('Escape')
  await main.getByRole('button', { name: 'Close Game' }).click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Close it' })
    .click()
  await expect
    .poll(() => calls)
    .toEqual([{ method: 'DELETE', path: `/tunnels/${game}`, body: null }])
  await page.setViewportSize({ width: 375, height: 812 })
  await fits(page)
})

test('the private network is one page with a map', async ({ page }) => {
  const { calls } = await workspace(page, { answers: mesh() })
  await page.goto('/private-network')
  await expect(
    page.getByRole('img', { name: /Cloud is connected to Home/ }),
  ).toBeVisible()
  const main = page.locator('main')
  await expect(main).toContainText('10.90.0.2:8123')
  await main.getByRole('button', { name: 'Share something' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('What to share').click()
  await page.getByRole('option', { name: 'This dashboard' }).click()
  await expect(dialog.getByLabel('Service port')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Share the dashboard' }).click()
  await expect(dialog).toHaveCount(0)
  await main.getByRole('button', { name: 'Remove Laptop' }).click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Remove device' })
    .click()
  await expect
    .poll(() => calls)
    .toEqual([
      {
        method: 'POST',
        path: '/mesh/services',
        body: {
          name: 'Kloud dashboard',
          connector_id: cloud,
          port: 8080,
          target: { kind: 'dashboard', port: 8080 },
        },
      },
      { method: 'DELETE', path: `/mesh/devices/${device}`, body: null },
    ])
  await page.setViewportSize({ width: 375, height: 812 })
  await fits(page)
})

test('a new device gets its configuration once', async ({ page }) => {
  await workspace(page, {
    answers: { ...mesh(), 'POST /mesh/devices': { config: '[Interface]' } },
  })
  await page.goto('/private-network')
  await page.getByRole('button', { name: 'Add device' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Device name').fill('Phone')
  await dialog.getByRole('button', { name: 'Add device' }).click()
  await expect(
    dialog.getByRole('img', { name: 'WireGuard configuration code' }),
  ).toBeVisible()
  await expect(
    dialog.getByRole('link', { name: 'Download configuration' }),
  ).toHaveAttribute('download', 'kloud.conf')
})
