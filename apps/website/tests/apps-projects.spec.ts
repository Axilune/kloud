import { expect, test } from '@playwright/test'
import { app, cloud, database, space, workspace } from './fixtures/workspace'

const friendly = '20000000-0000-4000-8000-0000000000aa'
const member = '10000000-0000-4000-8000-0000000000aa'
const now = new Date().toISOString()
const project = (slug: string, name: string, more: object = {}) => ({
  slug,
  name,
  standalone: false,
  space: null,
  can_manage: true,
  can_create: true,
  owned: true,
  ...more,
})
const trend = [9, 10, 12, 11, 12].map((item) => item * 1_000_000)
/** Two projects, and one app without a project. */
const several = {
  own_name: 'Root Space',
  can_create_project: true,
  spaces: [{ id: space, name: "Friend's space" }],
  projects: [
    project('shop', 'Shop'),
    project('insights', 'Insights'),
    project('docs', 'Docs', { standalone: true }),
    project('wiki', 'Wiki', { standalone: true, space }),
  ],
  apps: [
    app('web', 'Web', {
      addresses: [
        { label: 'shop.example.test', url: 'https://shop.example.test/' },
      ],
      cpu: 3.14,
      trend,
    }),
    app('worker', 'Worker', {
      state: 'failed',
      deployment: 'failed',
      trend,
    }),
    app('data', 'Data', {
      type: 'database',
      id: database,
      kind: 'PostgreSQL',
      version: '17.6',
      deployed: null,
      volumes: [
        { name: 'data', size: 2147483648, share: 1, limit: 0, over: false },
      ],
    }),
    app('import', 'Import', {
      project: 'insights',
      state: 'stopped',
      servers: ['Home'],
    }),
    app('docs', 'Docs', { project: 'docs', servers: ['Home'] }),
    app('wiki', 'Wiki', { project: 'wiki' }),
  ],
}
const answers = {
  'GET /apps': several,
  'GET /projects/shop/services/web/domains': [
    {
      config: { hostname: 'shop.example.test', path: '/' },
      certificate: { expires: '2027-03-18T00:00:00.000Z' },
      uploaded: null,
      error: null,
    },
  ],
  'GET /projects/shop/services': {
    can_create: true,
    services: [
      { slug: 'web', name: 'Web' },
      { slug: 'worker', name: 'Worker' },
    ],
  },
  'GET /projects/shop/dns/access-scopes': { zones: [] },
  'GET /projects/shop/access': {
    grant_mode: 'id',
    members: [
      {
        id: member,
        username: 'aiko',
        name: 'Aiko',
        email: 'aiko@example.test',
        disabled: false,
        role: 'member',
        grants: [],
        service_grants: [
          { capability: 'read', service: 'web' },
          { capability: 'deploy', service: 'web' },
          { capability: 'read', service: 'worker' },
        ],
      },
    ],
  },
}

test('apps are filtered by kind, and grouped the way someone chose', async ({
  page,
}) => {
  await workspace(page, { answers })
  await page.goto('/apps')
  const main = page.locator('main')
  await expect(main).toContainText(
    '4 apps and databases in 2 projects, and 1 on its own.',
  )
  for (const name of ['Shop', 'Insights', 'On their own'])
    await expect(main.getByRole('heading', { name, exact: true })).toBeVisible()
  await main.getByRole('radio', { name: 'Databases' }).click()
  await expect(page).toHaveURL(/tab=databases/)
  await expect(main.getByRole('row')).toHaveCount(2)
  await main.getByRole('radio', { name: 'Need attention' }).click()
  await expect(main.getByRole('link', { name: /^Worker/ })).toBeVisible()
  await expect(main.getByRole('row')).toHaveCount(2)
  await main.getByRole('radio', { name: 'All', exact: true }).click()
  await main.getByRole('combobox', { name: 'Order of the list' }).click()
  await page.getByRole('option', { name: 'Group by server' }).click()
  await expect(main.getByRole('heading', { name: 'Home' })).toBeVisible()
  await expect(main.getByRole('heading', { name: 'Shop' })).toHaveCount(0)
  await page.reload()
  await expect(main.getByRole('heading', { name: 'Home' })).toBeVisible()
  await main.getByLabel('Filter by name, address or server').fill('shop.ex')
  await expect(main.getByRole('row')).toHaveCount(2)
})

test('a project shows how it fits together and can be renamed', async ({
  page,
}) => {
  const { calls } = await workspace(page, { answers })
  await page.goto('/projects/shop')
  const main = page.locator('main')
  await expect(main).toContainText('certificate valid until')
  await expect(
    main.getByRole('link', { name: /^shop.example.test Leads to Web/ }),
  ).toHaveAttribute('href', /applications\/web\?tab=domains$/)
  await expect(main).toContainText('PostgreSQL, 2.0 GiB')
  await page.getByRole('button', { name: 'Rename' }).click()
  await page.getByRole('dialog').getByLabel('Name').fill('Store')
  await page.getByRole('dialog').getByRole('button', { name: 'Rename' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(calls).toEqual([
    { method: 'PUT', path: '/admin/projects/shop', body: { name: 'Store' } },
  ])
})

test('what someone can do is picked per app', async ({ page }) => {
  const { calls } = await workspace(page, { answers })
  await page.goto('/projects/shop?tab=access')
  const main = page.locator('main')
  await expect(main).toContainText('Deploy Web. See Worker.')
  await main.getByRole('button', { name: 'Change Aiko' }).click()
  const box = (name: string) => main.getByRole('checkbox', { name })
  await expect(box('Deploy and set up: Web')).toBeChecked()
  await expect(
    main.getByRole('button', { name: 'Save', exact: true }),
  ).toBeDisabled()
  // Not seeing an app takes the other rights on it along.
  await box('See it: Web').click()
  await expect(box('Deploy and set up: Web')).not.toBeChecked()
  // Another right brings seeing it with it.
  await box('Show secrets: Web').click()
  await expect(box('See it: Web')).toBeChecked()
  await box('See it: Every app, also later ones').click()
  await expect(box('See it: Worker')).toBeDisabled()
  await main.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(main).toContainText('Saved what Aiko can do.')
  expect(calls).toHaveLength(1)
  expect(calls[0]).toMatchObject({
    method: 'PUT',
    path: `/projects/shop/access/members/${member}`,
    body: { role: 'member', grants: [], pm2_grants: [] },
  })
  expect(calls[0]!.body).not.toHaveProperty('dns_grants')
  expect(calls[0]!.body.service_grants).toHaveLength(4)
  for (const grant of [
    { capability: 'read', service: 'worker' },
    { capability: 'reveal', service: 'web' },
    { capability: 'read', service: 'web' },
    { capability: 'read', service: null },
  ])
    expect(calls[0]!.body.service_grants).toContainEqual(grant)
})

test('someone new gets everything in a project, and a link to send', async ({
  page,
}) => {
  const { calls } = await workspace(page, {
    answers: {
      ...answers,
      'POST /projects/shop/access/members': {
        ok: true,
        enrollmentUrl: 'https://kloud.example.test/enroll#made-up',
      },
    },
  })
  await page.goto('/projects/shop?tab=access')
  await page.getByRole('button', { name: 'Give someone access' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Email address').fill('lee@example.test')
  await dialog.getByRole('button', { name: /^Everything in this/ }).click()
  await dialog.getByRole('button', { name: 'Give access' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('main')).toContainText('enroll#made-up')
  expect(calls[0]!.body).toMatchObject({
    email: 'lee@example.test',
    role: 'admin',
  })
})

test('the home of a space shows its share and its last deployments', async ({
  page,
}) => {
  const run = (id: string, service: string, status: string) => ({
    id,
    kind: 'run',
    project: 'wiki',
    service,
    name: 'Wiki',
    project_name: 'Wiki',
    standalone: true,
    space,
    server: cloud,
    server_name: 'Cloud',
    status,
    created: now,
    started: now,
    finished: now,
    commit: null,
    message: 'Write about the garden',
    manual: true,
    actor: 'Sam',
    can_deploy: true,
  })
  await workspace(page, {
    friend: true,
    answers: {
      'GET /deployments': {
        deployments: [
          run(friendly, 'wiki', 'succeeded'),
          run(member, 'wiki', 'failed'),
        ],
        more: false,
        servers: [],
      },
      'GET /spaces': {
        can_manage: false,
        spaces: [
          {
            id: space,
            name: "Friend's space",
            limits: {
              memory_mb: 2048,
              cpus: 2,
              storage_gb: 10,
              servers: [cloud],
              domains: ['sam.example.test'],
              own_domains: false,
            },
            servers: [{ id: cloud, name: 'Cloud' }],
            used: { memory_mb: 840, cpus: 0.5 },
            members: [],
            projects: [],
          },
        ],
      },
    },
  })
  await page.goto('/')
  const main = page.locator('main')
  await expect(main).toContainText('1 of 1 app is running on Cloud.')
  await expect(main).toContainText('840 MB of 2 GB')
  await expect(main).toContainText('Below sam.example.test')
  // Only the latest one of each app.
  await expect(
    main.getByRole('link', { name: 'Log', exact: true }),
  ).toHaveCount(1)
  await expect(main.getByRole('link', { name: 'Change' })).toHaveCount(0)
})

test('the search finds actions once something is typed, and other spaces', async ({
  page,
}) => {
  await workspace(page, { answers })
  await page.goto('/')
  await page
    .getByRole('button', { name: /Search or run/ })
    .first()
    .click()
  const search = page.getByRole('combobox', { name: 'Search or run' })
  await expect(page.getByRole('option', { name: /^Web/ })).toBeVisible()
  await expect(page.getByRole('option', { name: /^Deploy Web/ })).toHaveCount(0)
  await search.fill('variables web')
  await expect(page.getByRole('option')).toHaveCount(1)
  await search.press('Enter')
  await expect(page).toHaveURL(/applications\/web\?tab=variables$/)
  await page.keyboard.press('ControlOrMeta+k')
  await search.fill('friend')
  await page.getByRole('option', { name: /Friend's space/ }).click()
  await expect(page).toHaveURL(/\/$/)
  await expect(page.locator('main')).toContainText('1 of 1 app is running')
})

test('a repository shows what was found, and can be saved without deploying', async ({
  page,
}) => {
  const revision = '60000000-0000-4000-8000-0000000000aa'
  const { calls } = await workspace(page, {
    answers: {
      'GET /git-repositories': {
        can_connect: true,
        apps: [{ id: 'a', name: 'Kloud' }],
        repositories: ['me/blog', 'team/shop'].map((name) => ({
          name,
          url: `https://github.com/${name}`,
        })),
        failed: [],
        more: false,
      },
      'POST /git-link': {
        access: 'connection',
        connection_id: '50000000-0000-4000-8000-000000000001',
        connection: 'Kloud',
        auto_deploy: true,
        repository: 'team/shop',
        repository_id: '1',
        provider_url: 'https://github.com',
        branch: 'main',
        branches: ['main', 'next'],
        inspection: {
          framework: 'next',
          options: [
            {
              kind: 'dockerfile',
              build_file: 'apps/web/Dockerfile',
              context: '.',
              app_root: '.',
              port: 3000,
              reason: 'apps/web/Dockerfile builds a container.',
              arguments: ['NPM_TOKEN'],
            },
          ],
        },
      },
      'POST /apps': { project: 'front', slug: 'front' },
      'PUT /projects/front/services/front/configuration': { id: revision },
    },
  })
  await page.goto('/apps/new')
  await page.getByRole('button', { name: 'GitHub App' }).click()
  await page.getByRole('combobox', { name: 'Repository' }).click()
  await expect(page.getByText('team on GitHub')).toBeVisible()
  await page.getByRole('option', { name: 'team/shop' }).click()

  // What opened it is said in one line, and the other ways are a click away.
  await expect(page.getByText('GitHub App: Kloud')).toBeVisible()
  await expect(page.getByRole('button', { name: 'SSH key' })).toHaveCount(0)
  await expect(page.getByText('Kloud found a Next.js app')).toBeVisible()
  await expect(page.getByLabel('Dockerfile', { exact: true })).toHaveValue(
    'apps/web/Dockerfile',
  )
  await expect(page.getByLabel('Port the app listens on')).toHaveValue('3000')
  await expect(page.getByText('NPM_TOKEN still has no value')).toBeVisible()
  await page.getByRole('button', { name: 'Change paths' }).click()
  await page
    .getByLabel('Only deploy a push when these files change')
    .fill('apps/web/**')
  await expect(
    page.getByText('Only if something changed in apps/web/**'),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Use another way' }).click()
  await expect(page.getByRole('button', { name: 'SSH key' })).toBeVisible()

  await page.getByLabel('Name', { exact: true }).fill('Front')
  await page.getByRole('button', { name: 'Save without deploying' }).click()
  await page.waitForURL('**/projects/front/applications/front')
  expect(
    calls.find((call) => call.path.endsWith('/configuration')),
  ).toMatchObject({
    body: {
      config: {
        source: {
          config: {
            repository: 'team/shop',
            build_file: 'apps/web/Dockerfile',
            watch_paths: ['apps/web/**'],
          },
        },
      },
    },
  })
  expect(calls.some((call) => call.path.endsWith('/deploy'))).toBe(false)
})

test('a project can be made on the way, without sending the new app', async ({
  page,
}) => {
  const { calls } = await workspace(page, {
    answers: { 'GET /apps': several, 'POST /admin/projects': {} },
  })
  await page.goto('/apps/new?kind=image')
  await page.getByLabel('Image', { exact: true }).fill('ghcr.io/team/api:1')
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('api')
  await page.getByRole('button', { name: 'New project' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Name').fill('Insights')
  await dialog.getByRole('button', { name: 'Create project' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('combobox', { name: 'Project' })).toHaveText(
    'Insights',
  )
  expect(calls.map((call) => call.path)).toEqual(['/admin/projects'])
})
