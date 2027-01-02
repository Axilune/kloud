import { test, expect } from '@playwright/test'
import { s3App } from '@kloud/protocol/buckets'
import {
  cloud,
  home,
  password,
  revision,
  workspace,
  app as workspaceApp,
} from './fixtures/workspace'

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
  const project = (slug: string, name: string) => ({
    slug,
    name,
    standalone: false,
    space: null,
    can_manage: true,
    can_create: true,
    owned: true,
  })
  await workspace(page, {
    answers: {
      'GET /apps': {
        can_create_project: true,
        spaces: [],
        projects: [
          'Shop',
          'Notes',
          'Wiki',
          'Blog',
          'Games',
          'Mail',
          'Music',
          'Maps',
          'Photos',
        ].map((name) => project(name.toLowerCase(), name)),
        apps: [],
      },
    },
  })
  await page.goto('/connect/cloudflare')
  const choice = page.getByRole('combobox', { name: 'Project' })
  await choice.focus()
  await page.keyboard.press('Enter')
  await page.keyboard.type('note')
  await expect(page.getByRole('option')).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect(choice).toContainText('Notes')
  await expect(choice).toBeFocused()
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
  await page.getByRole('radio', { name: /^Trusted/ }).click()
  await expect(page.getByLabel(/Memory for all their apps/)).toHaveCount(0)
  await page.getByLabel(/^All of them/).click()
  await page.getByRole('button', { name: 'Create the space' }).click()
  await expect.poll(() => calls.length).toBeGreaterThan(0)
  expect(calls[0]).toMatchObject({
    method: 'POST',
    path: '/spaces',
    body: { name: 'Alex', limits: { trusted: true, all_servers: true } },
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
  await page.getByRole('button', { name: 'Change new' }).first().click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Invited')
  await expect(
    dialog.getByRole('checkbox', { name: /turned off/i }),
  ).toHaveCount(0)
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
  await page.getByRole('button', { name: 'Actions for Worker' }).click()
  await page.getByRole('menuitem', { name: 'Add a tag' }).click()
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
  await page.getByRole('button', { name: 'Save for later' }).click()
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
  await page.getByRole('button', { name: 'Public repository' }).click()
  await page
    .getByLabel('Repository link')
    .fill('https://github.com/someone/secret')
  await expect(page.locator('main')).toContainText(
    'This repository is private, or it does not exist.',
  )
})

test('how Kloud opens a repository is asked before its link', async ({
  page,
}) => {
  const closed = {
    access: 'none',
    repository: 'team/app',
    provider_url: 'https://git.example.com',
    message: 'Kloud cannot read this repository.',
    help: {
      can_connect: true,
      token: { provider: 'git', steps: ['Create an access token.'] },
    },
  }
  const { calls } = await workspace(page, {
    answers: {
      'POST /git-link': closed,
      // The app exists once it has a connection.
      'POST /projects/app/git-link': closed,
      'POST /apps': { project: 'app', slug: 'app' },
      'POST /projects/app/git-connections': {
        id: 'c',
        url: 'x',
        public_key: 'ssh-ed25519 AAAA kloud',
      },
    },
  })
  await page.goto('/apps/new')
  const link = page.getByLabel('Repository link')
  const way = (name: string) => page.getByRole('button', { name, exact: true })
  await expect(way('GitHub App')).toBeVisible()
  await expect(way('Public repository')).toBeVisible()
  await expect(way('SSH key')).toBeVisible()
  await expect(link).toBeHidden()
  await way('Username and password').click()
  await expect(
    page.getByText('Enter the repository link above first.'),
  ).toBeVisible()

  // A password in the address moves to its own field, and is never checked.
  await link.fill('https://me:p%40ss@git.example.com/team/app.git')
  await expect(link).toHaveValue('https://git.example.com/team/app.git')
  await expect(page.getByLabel('Username', { exact: true })).toHaveValue('me')
  await expect(page.getByLabel('Password or access token')).toHaveValue('p@ss')
  await expect(page.getByText('Create an access token.')).toBeVisible()
  expect(JSON.stringify(calls)).not.toContain('p%40ss')
  await way('Save and open the repository').click()
  await expect
    .poll(() => calls.find((call) => call.path.endsWith('git-connections')))
    .toMatchObject({
      body: {
        provider: 'git',
        url: 'https://me:p%40ss@git.example.com/team/app.git',
      },
    })

  // An SSH address asks for a key by itself.
  await link.fill('ssh://git@git.example.com:2222/team/app.git')
  await expect(way('SSH key')).toHaveAttribute('aria-pressed', 'true')
  await way('Create the key').click()
  await expect(page.getByLabel('Add this key to the repository')).toHaveValue(
    /^ssh-ed25519/,
  )
  expect(calls.at(-1)?.body).toMatchObject({
    url: 'ssh://git@git.example.com:2222/team/app.git',
  })
})

const installed = {
  can_connect: true,
  apps: [
    {
      id: 'a',
      name: 'Kloud',
      manage_url: 'https://github.com/apps/kloud/installations/new',
    },
  ],
  repositories: ['me/blog', 'team/api', 'team/shop'].map((name) => ({
    name,
    url: `https://github.com/${name}`,
  })),
  failed: [],
  more: false,
}
test('a repository of the GitHub App is found by typing its name', async ({
  page,
}) => {
  const { calls } = await workspace(page, {
    answers: {
      'GET /git-repositories': installed,
      'POST /git-link': (body: { url: string }) => ({
        access: 'connection',
        connection_id: '50000000-0000-4000-8000-000000000001',
        connection: 'Kloud',
        auto_deploy: true,
        repository: body.url.replace('https://github.com/', ''),
        repository_id: '1',
        provider_url: 'https://github.com',
        branch: 'main',
        branches: ['main'],
        inspection: {
          options: [
            {
              kind: 'dockerfile',
              build_file: 'Dockerfile',
              context: '.',
              app_root: '.',
              port: 3000,
              reason: 'It has a Dockerfile.',
            },
          ],
        },
      }),
      'POST /apps': { project: 'shop', slug: 'shop' },
      'PUT /projects/shop/services/shop/configuration': { id: revision },
    },
  })
  await page.goto('/apps/new')
  await page.getByRole('button', { name: 'GitHub App' }).click()
  await expect(page.getByLabel('Repository link')).toBeHidden()
  await page.getByRole('combobox', { name: 'Repository' }).focus()
  await page.keyboard.type('shop')
  await expect(page.getByPlaceholder('Search')).toHaveValue('shop')
  await expect(page.getByRole('option')).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect(page.getByText('Every push deploys on its own.')).toBeVisible()
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('shop')
  expect(calls).toEqual([
    {
      method: 'POST',
      path: '/git-link',
      body: { url: 'https://github.com/team/shop' },
    },
  ])
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect
    .poll(() => calls.find((call) => call.path.endsWith('/configuration')))
    .toMatchObject({
      body: {
        config: {
          source: {
            type: 'github',
            config: { repository: 'team/shop', enabled: true },
          },
        },
      },
    })
})

test('without a GitHub App it is set up first, and no app is made for it', async ({
  page,
}) => {
  const { calls } = await workspace(page, {
    answers: {
      'GET /git-repositories': { ...installed, apps: [], repositories: [] },
    },
  })
  await page.goto('/apps/new')
  await page.getByRole('button', { name: 'GitHub App' }).click()
  await expect(page.getByText('No GitHub App is connected yet.')).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Create GitHub App' }),
  ).toBeEnabled()
  expect(calls).toEqual([])
})

const gigabyte = 1024 ** 3
const listed = (more: object) => ({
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
      },
    ],
    apps: [
      {
        type: 'service',
        project: 'shop',
        slug: 'web',
        name: 'Web',
        tag: null,
        kind: 'Docker image',
        state: 'running',
        deployment: 'succeeded',
        deployed: null,
        addresses: [],
        servers: ['Cloud'],
        memory: 6 * gigabyte,
        memory_limit: null,
        memory_warning: null,
        volumes: [],
        cpu: 0,
        trend: [5 * gigabyte, 6 * gigabyte],
        can_deploy: true,
        ...more,
      },
    ],
  },
})
test('memory is red only once it is over a limit that someone set', async ({
  page,
}) => {
  await workspace(page, { answers: listed({}) })
  await page.goto('/apps')
  const number = page.getByText('6.0 GiB').first()
  await expect(number).not.toHaveClass(/text-status-danger/)
  const { calls } = await workspace(page, {
    answers: listed({ memory_warning: 5 * gigabyte }),
  })
  await page.reload()
  await expect(number).toHaveClass(/text-status-danger/)
  await page.goto('/projects/shop/applications/web')
  await expect(page.getByText('Red above 5.0 GiB')).toBeVisible()
  await page.getByRole('button', { name: 'Change the limit' }).click()
  await page.getByLabel('Red above', { exact: true }).fill('8')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect
    .poll(() => calls.at(-1))
    .toMatchObject({
      method: 'PUT',
      path: '/projects/shop/services/web/memory-warning',
      body: { bytes: 8 * gigabyte },
    })
})

test('the last log of a container that is gone can be read', async ({
  page,
}) => {
  const end = {
    name: 'web-1',
    server: 'Cloud',
    started: new Date(Date.now() - 600000).toISOString(),
    finished: new Date(Date.now() - 300000).toISOString(),
    out_of_memory: false,
    asked: false,
    error: null,
    times: 1,
    removed: true,
  }
  await workspace(page, {
    answers: {
      'GET /projects/shop/ended': {
        kept: { count: 20, days: 14 },
        watching: true,
        ends: [
          { ...end, id: 'one', exit_code: 137, out_of_memory: true },
          { ...end, id: 'two', exit_code: 1, times: 4 },
          { ...end, id: 'three', exit_code: 0, asked: true },
        ],
      },
      'GET /projects/shop/ended/one': { output: 'loading\nno more memory\n' },
    },
  })
  await page.goto('/projects/shop/applications/web?tab=logs')
  const main = page.locator('main')
  await expect(main).toContainText('Ran out of memory')
  await expect(main).toContainText('Crashed with exit code 1, 4 times in a row')
  await expect(main).toContainText('Was stopped or replaced')
  await page.getByRole('button', { name: 'Last log' }).first().click()
  await expect(page.getByRole('dialog')).toContainText('no more memory')
})

test('ClickHouse restarts for new settings only after a question', async ({
  page,
}) => {
  const store = '/projects/shop/databases/40000000-0000-4000-8000-000000000001'
  const settings = {
    queries: 'default',
    server: 'default',
    level: null,
    memory_mb: null,
    connections: null,
    concurrent: null,
    custom: '',
  }
  const { calls } = await workspace(page, {
    answers: {
      'GET /projects/shop/databases': {
        can_create: true,
        can_restore: true,
        can_destinations: true,
        can_manage_access: true,
        resources: [
          {
            id: '40000000-0000-4000-8000-000000000001',
            slug: 'data',
            name: 'Data',
            connector_id: cloud,
            engine: 'clickhouse',
            version: '26',
            state: 'ready',
            created: null,
            permissions: { read: true, manage: true },
          },
        ],
      },
      [`GET ${store}`]: {
        id: '40000000-0000-4000-8000-000000000001',
        name: 'Data',
        slug: 'data',
        engine: 'clickhouse',
        version: '26',
        connector_id: cloud,
        state: 'ready',
        jobs: [],
        archives: [],
        policies: [],
        runtime: {
          state: 'running',
          health: 'healthy',
          seen: null,
          stale: false,
        },
        public: null,
      },
      [`GET ${store}/settings`]: {
        ready: true,
        settings,
        logs: { queries: 1000000, server: 3 * gigabyte, measured: 'x' },
      },
    },
  })
  await page.goto(`${store}?tab=settings`)
  await expect(page.locator('main')).toContainText('3.0 GiB now')
  await page.getByRole('combobox', { name: 'Query logs' }).click()
  await page.getByRole('option', { name: 'Off' }).click()
  await page.getByRole('button', { name: 'Save and restart' }).click()
  expect(calls.filter((call) => call.method === 'PUT')).toEqual([])
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Save and restart' })
    .click()
  await expect
    .poll(() => calls.find((call) => call.method === 'PUT')?.body)
    .toEqual({ ...settings, queries: 'off' })
  await expect(page.getByRole('dialog')).toBeHidden()
  await page.getByRole('button', { name: 'Clear', exact: true }).last().click()
  await expect(page.getByRole('dialog')).toContainText('cannot be undone')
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
  await page.getByRole('switch', { name: 'Encrypted' }).click()
  const dialog = page.getByRole('dialog')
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
    const crashes: string[] = []
    page.on('pageerror', (error) => crashes.push(error.message))
    for (const path of [
      ...['/', '/apps', '/apps/new', '/deployments', '/domains', '/servers'],
      ...['/people', '/people/new-space', '/settings', '/projects/shop'],
      ...[settings, data],
    ]) {
      await page.goto(path)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      // A page can also break once its data is there.
      await page.waitForLoadState('networkidle')
      await expect(page.getByText('Unable to open this page')).toHaveCount(0)
      expect(crashes, path).toEqual([])
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        ),
        path,
      ).toBeLessThanOrEqual(0)
    }
  })

test('the name of an app opens a list to hop to another one', async ({
  page,
}) => {
  await workspace(page, {
    answers: {
      'GET /projects/shop/applications/worker': {
        slug: 'worker',
        name: 'Worker',
        type: 'application',
        can_update: true,
        can_deploy: true,
      },
      'GET /projects/shop/services/worker/configuration': {
        compose_targets: {},
        revisions: [],
        runs: [],
        can_reveal: false,
        needs_deployment: false,
      },
    },
  })
  await page.goto('/projects/shop/applications/web?tab=logs')
  const name = page.getByRole('heading', { level: 1 }).getByRole('button')
  await name.click()
  const search = page.getByRole('combobox', { name: 'Find an app or database' })
  await expect(search).toBeFocused()
  await search.fill('worker')
  await expect(page.getByRole('option')).toHaveCount(1)
  await expect(page.getByRole('option')).toHaveAttribute(
    'href',
    /applications\/worker\?tab=logs$/,
  )
  await search.press('Enter')
  await expect(page).toHaveURL(/applications\/worker\?tab=logs$/)
  await expect(name).toHaveText('Worker')
  // One line, with the arrows right behind the name.
  const box = (await name.boundingBox())!
  expect(box.height).toBeLessThan(45)
  expect(box.width).toBeLessThan(150)
})

test('the project arrows lead to an app of another project, on the same tab', async ({
  page,
}) => {
  const project = (slug: string, name: string) => ({
    slug,
    name,
    standalone: false,
    space: null,
    can_manage: true,
    can_create: true,
  })
  const app = (project: string, slug: string, name: string) => ({
    ...workspaceApp(slug, name),
    project,
  })
  await workspace(page, {
    answers: {
      'GET /apps': {
        own_name: 'Root Space',
        can_create_project: true,
        spaces: [],
        projects: [project('shop', 'Shop'), project('lab', 'Lab')],
        apps: [
          app('shop', 'web', 'Web'),
          app('shop', 'worker', 'Worker'),
          app('lab', 'camera', 'Camera'),
        ],
      },
      'GET /projects/lab/applications/camera': {
        slug: 'camera',
        name: 'Camera',
        type: 'application',
        can_update: true,
        can_deploy: true,
      },
      'GET /projects/lab/ended': {
        kept: { count: 20, days: 14 },
        watching: true,
        ends: [],
      },
      'GET /projects/lab/services/camera/server-move': {
        current: null,
        copies: [],
        back: null,
        servers: [],
      },
      'GET /projects/lab/services/camera/configuration': {
        compose_targets: {},
        revisions: [],
        runs: [],
        can_reveal: false,
        needs_deployment: false,
      },
    },
  })
  await page.goto('/projects/shop/applications/web?tab=logs')
  const name = page.getByRole('heading', { level: 1 }).getByRole('button')
  await name.click()
  // Only what is in this project.
  await expect(page.getByRole('option')).toHaveCount(2)
  await expect(page.getByRole('option', { name: /Camera/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /another project/i }).click()
  await page.getByRole('option', { name: /Lab/ }).click()
  await page.getByRole('option', { name: /Camera/ }).click()
  await expect(page).toHaveURL(/lab\/applications\/camera\?tab=logs$/)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Camera')
})

test('a commit opens a menu with its page and ways to copy it', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const now = new Date().toISOString(),
    commit = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
    url = `https://git.example.test/me/web/commit/${commit}`
  const run = (id: number, commit_url: string | null) => ({
    id: `60000000-0000-4000-8000-00000000000${id}`,
    kind: 'run',
    project: 'shop',
    service: 'web',
    name: 'Web',
    project_name: 'Shop',
    standalone: false,
    space: null,
    server: cloud,
    server_name: 'Cloud VPS',
    status: 'succeeded',
    created: now,
    started: now,
    finished: now,
    commit,
    commit_url,
    message: null,
    manual: true,
    actor: 'owner',
    can_deploy: true,
  })
  await workspace(page, {
    answers: {
      'GET /deployments': {
        deployments: [run(1, url), run(2, null)],
        more: false,
        servers: [{ id: cloud, name: 'Cloud VPS' }],
      },
    },
  })
  await page.goto('/deployments')
  const commits = page.locator('main').getByRole('button', { name: /a1b2c3d/ })
  await commits.first().click()
  await expect(page.getByRole('menuitem', { name: /^Open/ })).toHaveAttribute(
    'href',
    url,
  )
  await page.getByRole('menuitem', { name: 'Copy link' }).click()
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(url)
  // The row leads to the deployment, the commit inside it does not.
  await expect(page).toHaveURL(/\/deployments$/)
  // Without a web page only the ID is left.
  await commits.nth(1).click()
  await expect(page.getByRole('menuitem')).toHaveCount(1)
  await page.getByRole('menuitem', { name: 'Copy commit ID' }).click()
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(commit)
})

test('an app of PM2 gets a domain straight on its own server', async ({
  page,
}) => {
  const zone = '90000000-0000-4000-8000-000000000001',
    made = '90000000-0000-4000-8000-000000000002'
  const node = (id: string, name: string, more: object) => ({
    id,
    name,
    host: null,
    supported: true,
    proxy: true,
    online: true,
    suggested: null,
    dns_address: '203.0.113.5',
    enabled: false,
    address: null,
    endpoint: null,
    error: null,
    reporting: false,
    connected: [],
    post_quantum: false,
    ...more,
  })
  const { calls } = await workspace(page, {
    answers: {
      'GET /mesh': {
        nodes: [
          node(cloud, 'Cloud', {
            enabled: true,
            endpoint: '203.0.113.5:51820',
          }),
          node(home, 'Home', { enabled: true, dns_address: null }),
        ],
        containers: [],
        services: [],
        devices: [],
        tunnels: [],
        zones: [{ id: zone, name: 'example.com' }],
      },
      'GET /found-containers': { servers: [], containers: [] },
      'POST /tunnels': { id: made },
      [`POST /tunnels/${made}/dns`]: { unchanged: false },
    },
  })
  await page.goto(`/public-access?kind=proxy&server=${home}&name=my-api`)
  const dialog = page.getByRole('dialog')
  // Only the other server has a public address.
  await expect(dialog).toContainText('Cloud passes them on')
  await page.goto(`/public-access?kind=proxy&server=${cloud}&name=my-api`)
  await expect(dialog).toContainText('They go straight to Cloud')
  await expect(dialog.getByLabel('Name', { exact: true })).toHaveValue('my-api')
  await dialog.getByLabel('Its port').fill('3000')
  await dialog.getByLabel('Domain').fill('api.example.com')
  await expect(dialog).toContainText('Kloud points it at 203.0.113.5')
  await dialog.getByRole('button', { name: 'Open to the internet' }).click()
  await expect(dialog).toHaveCount(0)
  await expect
    .poll(() => calls)
    .toEqual([
      {
        method: 'POST',
        path: '/tunnels',
        body: {
          name: 'my-api',
          connector_id: cloud,
          entry_connector: cloud,
          target: { kind: 'server', port: 3000 },
          entry: { kind: 'domain', hostname: 'api.example.com', https: true },
        },
      },
      { method: 'POST', path: `/tunnels/${made}/dns`, body: { zone } },
    ])
})

test('a database is updated only after a question', async ({ page }) => {
  const now = new Date().toISOString()
  const { calls, database } = await workspace(page, {
    answers: {
      'GET /apps': {
        own_name: 'Root Space',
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
          },
        ],
        apps: [
          {
            type: 'database',
            id: '40000000-0000-4000-8000-000000000001',
            project: 'shop',
            slug: 'data',
            name: 'Data',
            tag: null,
            kind: 'PostgreSQL',
            version: '17.6',
            update: '17.12',
            state: 'running',
            deployment: null,
            deployed: now,
            addresses: [],
            servers: ['Cloud'],
            memory: null,
            memory_limit: null,
            memory_warning: null,
            volumes: [],
            cpu: null,
            trend: [],
            can_deploy: false,
          },
        ],
      },
    },
  })
  await page.goto(database)
  await expect(
    page.getByRole('button', { name: 'Space: Root Space. Switch space' }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Update to 17.12' }).click()
  const question = page.getByRole('alertdialog')
  await expect(question).toContainText('no backup yet')
  expect(calls).toHaveLength(0)
  await question.getByRole('button', { name: 'Update now' }).click()
  await expect.poll(() => calls.length).toBe(1)
  expect(calls[0]!.path).toBe(`${database}/update`)
})

test('a key of S3 storage is limited to buckets and shown once', async ({
  page,
}) => {
  const path = '/projects/shop/services/web'
  const secret = 'a-secret-key-that-is-shown-once'
  const { calls } = await workspace(page, {
    answers: {
      [`GET ${path}/configuration/${revision}`]: s3App(
        cloud,
        'web',
        password,
        'abc123',
        false,
      ),
      [`GET ${path}/s3`]: {
        version: null,
        buckets: ['music', 'photos'].map((name) => ({
          name,
          bytes: 2048,
          files: 2,
          access: name === 'photos' ? 'public' : 'private',
          deleting: false,
        })),
        keys: [],
        disk: { free: 1, total: 2 },
      },
      [`POST ${path}/s3/keys`]: { id: 'KEY', secret },
    },
  })
  await page.goto('/projects/shop/applications/web?tab=buckets')
  await page.getByRole('button', { name: 'New key' }).click()
  const dialog = page.getByRole('dialog')
  const create = dialog.getByRole('button', { name: 'Create key' })
  await dialog.getByLabel('What is it for?').fill('My site')
  await expect(create).toBeDisabled()
  await dialog.getByLabel('photos').click()
  await create.click()
  await expect(dialog).toContainText('KEY')
  await expect(dialog).not.toContainText(secret)
  expect(calls.at(-1)).toMatchObject({
    method: 'POST',
    body: { name: 'My site', buckets: ['photos'], write: true },
  })
  await dialog.getByRole('button', { name: 'Done' }).click()
  // A bucket with files only goes after its name was typed.
  await page.getByRole('button', { name: 'Delete music' }).click()
  const remove = dialog.getByRole('button', { name: 'Delete bucket and files' })
  await expect(remove).toBeDisabled()
  await dialog.getByLabel('Type music to delete it').fill('music')
  await remove.click()
  await expect
    .poll(() => calls.at(-1))
    .toMatchObject({ method: 'DELETE', path: `${path}/s3/buckets/music` })
})

test('a container of Docker Swarm is not stopped from Kloud', async ({
  page,
}) => {
  const id = 'c'.repeat(64)
  const task = `shop-web.1.${'x7'.repeat(12)}a`
  await workspace(page, {
    answers: {
      [`GET /connectors/${cloud}`]: {
        id: cloud,
        name: 'Cloud',
        host: 'docker-host',
        seen: new Date().toISOString(),
        stale: false,
        discovery: true,
        revoked: false,
        capabilities: ['runtime'],
      },
      [`GET /connectors/${cloud}/containers`]: [id, 'd'.repeat(64)].map(
        (container_id, index) => ({
          connector_id: cloud,
          connector_name: 'Cloud',
          host: 'docker-host',
          seen: new Date().toISOString(),
          stale: false,
          container_id,
          project: null,
          application: null,
          assignment: null,
          data: {
            name: index ? 'plain' : task,
            state: 'running',
            cpu: 0,
            memory: 1,
            memoryLimit: null,
          },
        }),
      ),
      ...Object.fromEntries(
        [id, 'd'.repeat(64)].map((item) => [
          `GET /connectors/${cloud}/containers/${item}/permissions`,
          {
            available: true,
            logs: true,
            lifecycle: true,
            terminal: true,
            configuration: true,
          },
        ]),
      ),
    },
  })
  await page.goto(`/servers/${cloud}?tab=containers`)
  await page.getByRole('button', { name: `Manage ${task}` }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('It belongs to the service shop-web.')
  await expect(dialog.getByRole('button', { name: 'stop' })).toHaveCount(0)
  await expect(
    dialog.getByRole('button', { name: 'Configuration' }),
  ).toBeDisabled()
  await dialog.getByRole('button', { name: 'Close container details' }).click()
  await page.getByRole('button', { name: 'Manage plain' }).click()
  await expect(dialog.getByRole('button', { name: 'stop' })).toBeEnabled()
})

test('adding a server explains Dokploy and a connector left behind', async ({
  page,
}) => {
  const setup = '70000000-0000-4000-8000-000000000001'
  await workspace(page, {
    answers: {
      [`GET /server-setups/${setup}`]: {
        id: setup,
        host: '203.0.113.9',
        port: 22,
        fingerprint: 'SHA256:made-up',
        key_kind: 'ED25519',
        post_quantum: true,
        username: 'root',
        has_password: true,
        logged_in: true,
        root: 'none',
        look: {
          os: 'Ubuntu 24.04',
          id: 'ubuntu',
          name: 'old-server',
          kernel: 'Linux',
          arch: 'x86_64',
          cpus: 4,
          memory: 8e9,
          disk: { total: 1e11, free: 5e10 },
          user: 'root',
          is_root: true,
          sudo: true,
          sudo_free: false,
          su: true,
          folder_filled: true,
          ports: { '80': 'docker-proxy', '443': 'docker-proxy' },
          docker: {
            installed: true,
            version: '28.5.0',
            error: null,
            compose: '2.39.4',
            compose_ok: true,
            podman: false,
            can_install: true,
          },
          connector: '/data/kloud',
          coolify: false,
          dokploy: true,
          reaches: true,
        },
        folder: '/data/kloud',
        address: 'https://kloud.example',
        addresses: ['https://kloud.example'],
        connector: null,
        kept: null,
        job: null,
        commands: { docker: '', install: '' },
      },
    },
  })
  await page.goto(`/servers/add?setup=${setup}`)
  await expect(page.getByText('Dokploy runs here')).toBeVisible()
  await expect(
    page.getByText(
      "cd '/data/kloud' && docker compose -f compose.connector.yaml down && rm .env compose.connector.yaml",
    ),
  ).toBeVisible()
})

test('a server that never connected can be removed', async ({ page }) => {
  const waiting = '20000000-0000-4000-8000-000000000003'
  const server = (id: string, name: string, seen: string | null) => ({
    id,
    name,
    host: null,
    seen,
    stale: !seen,
    discovery: false,
    revoked: false,
    capabilities: [],
  })
  const { calls } = await workspace(page, {
    answers: {
      'GET /connectors': [
        server(cloud, 'Cloud', new Date().toISOString()),
        server(waiting, 'Typo', null),
      ],
    },
  })
  await page.goto('/servers')
  const remove = page.getByRole('button', { name: 'Remove server' })
  // Only the one that waits has it here.
  await expect(remove).toHaveCount(1)
  await remove.click()
  const question = page.getByRole('alertdialog')
  await expect(question).toContainText('Remove Typo?')
  await question.getByRole('button', { name: 'Remove server' }).click()
  await expect
    .poll(() => calls)
    .toEqual([
      {
        method: 'PUT',
        path: `/admin/connectors/${waiting}`,
        body: { discovery: false, revoked: true },
      },
    ])
})

test('a failed update says why and shows how to do it by hand', async ({
  page,
}) => {
  const reason = 'The update did not start: denied'
  await workspace(page, {
    answers: {
      'GET /kloud-version': {
        version: '0.1.0',
        release: false,
        revision: 'abc1234',
      },
      [`GET /connectors/${cloud}`]: {
        id: cloud,
        name: 'Cloud',
        host: 'docker-host',
        seen: new Date().toISOString(),
        stale: false,
        discovery: true,
        revoked: false,
        capabilities: [],
        agent_status: {
          type: 'connector-status',
          version: 'main',
          revision: 'def5678',
          started_at: new Date().toISOString(),
          updater: {
            configured: true,
            enabled: true,
            state: 'failed',
            checked_at: new Date().toISOString(),
            completed_at: null,
            error: reason,
          },
        },
      },
    },
  })
  await page.goto(`/servers/${cloud}?tab=settings`)
  const section = page.getByRole('region', {
    name: 'Connector version and updates',
  })
  await expect(section).toContainText(reason)
  await expect(section).toContainText('KLOUD_VERSION=edge')
  await expect(section).toContainText('/install/compose.connector.yaml')
})

test('the last step looks again which encryption the server can do', async ({
  page,
}) => {
  const setup = '70000000-0000-4000-8000-000000000002'
  const state = (post_quantum: boolean) => ({
    id: setup,
    host: '203.0.113.9',
    port: 22,
    fingerprint: 'SHA256:made-up',
    key_kind: 'ED25519',
    post_quantum,
    username: 'root',
    has_password: true,
    logged_in: true,
    root: 'none',
    look: null,
    folder: '/data/kloud',
    address: 'https://kloud.example',
    addresses: ['https://kloud.example'],
    connector: { id: cloud, name: 'Cloud', connected: true, existing: false },
    kept: null,
    job: { kind: 'key', state: 'failed', log: '', error: null },
    commands: { docker: '', install: '' },
  })
  const { calls } = await workspace(page, {
    answers: {
      [`GET /server-setups/${setup}`]: state(false),
      [`POST /server-setups/${setup}/look`]: state(true),
    },
  })
  await page.goto(`/servers/add?setup=${setup}`)
  await page.getByRole('button', { name: 'Check again' }).click()
  await expect(page.getByText('also safe against future')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Check again' })).toHaveCount(0)
  expect(calls).toEqual([
    {
      method: 'POST',
      path: `/server-setups/${setup}/look`,
      body: { reconnect: true },
    },
  ])
})

const deletion = {
  apps: [
    { slug: 'web', name: 'Web' },
    { slug: 'worker', name: 'Worker' },
  ],
  databases: [
    {
      id: '40000000-0000-4000-8000-000000000001',
      name: 'Data',
      kind: 'PostgreSQL',
      backups: 2,
    },
  ],
  domains: ['shop.example.test'],
  leftovers: [],
  assigned: [],
  folders: false,
  connections: [],
  volumes: ['web-files', 'web-cache'].map((name) => ({
    server: cloud,
    server_name: 'Cloud',
    name,
    app: 'Web',
    size: 2048,
    stays: null,
  })),
  problems: [],
}
test('a project is deleted with its apps, and volumes stay unless ticked', async ({
  page,
}) => {
  const { calls } = await workspace(page, {
    answers: {
      'GET /projects/shop/deletion': deletion,
      'POST /projects/shop/delete': {
        deleted: true,
        left: [
          { name: 'web-files', server: 'Cloud', reason: 'A container uses it' },
        ],
      },
    },
  })
  await page.goto('/apps')
  await page
    .getByRole('button', { name: 'Actions for the project Shop' })
    .click()
  await page.getByRole('menuitem', { name: 'Delete project' }).click()
  const dialog = page.getByRole('dialog')
  for (const text of ['Web, Worker', 'Data (PostgreSQL)', 'shop.example.test'])
    await expect(dialog).toContainText(text)
  await expect(dialog).toContainText('2 backups stay')
  const button = dialog.getByRole('button', { name: /^Delete project/ })
  await expect(button).toBeDisabled()
  await dialog.getByRole('checkbox', { name: /^web-files/ }).click()
  await dialog.getByLabel('Type the name of the project').fill('Shop')
  await expect(button).toHaveText('Delete project and 1 volume')
  await button.click()
  await expect(dialog).toContainText('A container uses it')
  expect(calls.at(-1)).toEqual({
    method: 'POST',
    path: '/projects/shop/delete',
    body: {
      apps: ['web', 'worker'],
      databases: ['40000000-0000-4000-8000-000000000001'],
      volumes: [{ server: cloud, name: 'web-files' }],
    },
  })
})
test('a project that cannot be deleted now says why', async ({ page }) => {
  await workspace(page, {
    answers: {
      'GET /projects/shop/deletion': {
        ...deletion,
        problems: ['Home is offline.'],
      },
    },
  })
  await page.goto('/projects/shop?tab=settings')
  await page
    .locator('main')
    .getByRole('button', { name: 'Delete project' })
    .click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Home is offline.')
  await expect(
    dialog.getByRole('button', { name: 'Delete project' }),
  ).toBeDisabled()
})
test('someone who may not delete a project sees no way to', async ({
  page,
}) => {
  await workspace(page, {
    answers: {
      'GET /apps': {
        can_create_project: false,
        spaces: [],
        projects: [
          {
            slug: 'shop',
            name: 'Shop',
            standalone: false,
            space: null,
            can_manage: true,
            can_create: true,
            owned: false,
          },
        ],
        apps: [],
      },
    },
  })
  await page.goto('/projects/shop')
  await expect(
    page.getByRole('link', { name: 'Add an app' }).first(),
  ).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Settings', exact: true }),
  ).toHaveCount(await page.locator('nav a[href="/settings"]').count())
  await expect(
    page.getByRole('button', { name: /^Actions for the project/ }),
  ).toHaveCount(0)
})

test('a variable is for the build, for running or both, also by its comment', async ({
  page,
}) => {
  const path = '/projects/shop/services/worker'
  const { calls } = await workspace(page, {
    answers: {
      'GET /projects/shop/applications/worker': {
        slug: 'worker',
        name: 'Worker',
        type: 'application',
        can_update: true,
        can_deploy: true,
      },
      [`GET ${path}/configuration`]: {
        compose_targets: {},
        revisions: [{ id: revision, created: '2026-12-01T10:00:00Z' }],
        runs: [],
        can_reveal: true,
        needs_deployment: false,
        build_arguments: ['API_URL', 'NODE_VERSION'],
      },
      [`GET ${path}/configuration/${revision}`]: {
        connector_id: cloud,
        source: {
          type: 'github',
          connection: revision,
          repository: '1',
          repository_name: 'team/worker',
          branch: 'main',
          build_arguments: {},
          config: { kind: 'dockerfile', path: 'Dockerfile', context: '.' },
        },
        runtime: {
          environment: { API_URL: '********', TOKEN: '********' },
          ports: [],
          volumes: [],
          networks: [],
          restart: 'unless-stopped',
        },
        variable_types: { TOKEN: 'secret' },
      },
      [`GET ${path}/variables/${revision}`]: {
        text: 'API_URL="https://api.example.test"\nTOKEN="abc"\n',
      },
      [`PUT ${path}/variables`]: { id: revision },
    },
  })
  await page.goto('/projects/shop/applications/worker?tab=variables')
  const used = page.getByRole('combobox', { name: 'Used for' })
  await expect(used).toHaveCount(2)
  // The Dockerfile asks for it, and nobody chose something else.
  await expect(used.first()).toContainText('Automatic: build and running')
  await expect(page.getByText('Found for API_URL.')).toBeVisible()
  // A saved value comes from the server only when asked for, and can be edited.
  const value = page.getByLabel('Value', { exact: true }).first()
  await expect(value).toHaveValue('********')
  await expect(value).toHaveAttribute('type', 'password')
  await page.getByRole('button', { name: 'Show', exact: true }).first().click()
  await expect(value).toHaveValue('https://api.example.test')
  await expect(value).toHaveAttribute('type', 'text')
  await page.getByRole('button', { name: 'Hide', exact: true }).first().click()
  await expect(value).toHaveValue('********')
  await page.getByRole('button', { name: 'Show', exact: true }).first().click()
  await expect(value).toHaveValue('https://api.example.test')
  await value.press('End')
  await value.pressSequentially('/v2')
  await expect(value).toHaveValue('https://api.example.test/v2')
  await used.first().click()
  await page
    .getByRole('option', { name: 'Build and running', exact: true })
    .first()
    .click()
  await page.getByRole('radio', { name: '.env file' }).click()
  await page.getByRole('button', { name: 'Reveal variables' }).click()
  const text = page.getByLabel('Complete .env file')
  await expect(text).toHaveValue(/# kloud: build, runtime\nAPI_URL=/)
  await expect(text).toHaveValue(/# kloud: build secret\nTOKEN=/)
  // An ordinary comment means nothing, and no comment changes nothing.
  await text.fill(
    '# build\nAPI_URL=https://api.example.test\nTOKEN=abc\n# kloud: build\nVITE_NAME=Shop\n',
  )
  await page.getByRole('switch', { name: 'Type comments' }).click()
  await expect(text).not.toHaveValue(/# kloud/)
  await page.getByRole('radio', { name: 'List' }).click()
  await expect(used).toHaveText([/Build and running/, /Build secret/, /Build/])
  expect(calls).toEqual([])
})

test('a server says how it connects before it joins the private network', async ({
  page,
}) => {
  const server = (id: string, name: string, more = {}) => ({
    id,
    name,
    host: name,
    supported: true,
    online: true,
    suggested: '203.0.113.9',
    enabled: false,
    address: null,
    endpoint: null,
    visitors: false,
    error: null,
    reporting: false,
    connected: [],
    post_quantum: false,
    ...more,
  })
  const { calls } = await workspace(page, {
    answers: {
      'GET /mesh': {
        nodes: [
          server(cloud, 'Main', {
            enabled: true,
            reporting: true,
            address: '100.127.0.1',
            endpoint: '203.0.113.5:51820',
            visitors: true,
          }),
          server(home, 'Second'),
        ],
        containers: [],
        tunnels: [],
        zones: [],
        devices: [],
        services: [],
      },
      [`PUT /mesh/nodes/${home}`]: { saved: true },
    },
  })
  await page.goto('/private-network?tab=servers')
  await page.getByRole('button', { name: 'Add Second to network' }).click()
  const how = page.getByLabel('How Second connects')
  // Another one is open already, so this one need not be.
  await expect(
    how.getByRole('radio', { name: /It connects to the others/ }),
  ).toBeChecked()
  await expect(page.getByLabel('Public address of Second')).toHaveCount(0)
  await how.getByRole('radio', { name: /Other servers connect to it/ }).click()
  await expect(page.getByLabel('Public address of Second')).toHaveValue(
    '203.0.113.9',
  )
  await how.getByRole('radio', { name: /It connects to the others/ }).click()
  await page
    .getByRole('switch', { name: 'Visitors can reach it from the internet' })
    .click()
  await page.getByRole('button', { name: 'Add to network' }).click()
  await expect
    .poll(() => calls)
    .toEqual([
      {
        method: 'PUT',
        path: `/mesh/nodes/${home}`,
        body: { endpoint: null, visitors: true },
      },
    ])
})

test('an app from Git has one switch for pushes, and a list of files that count', async ({
  page,
}) => {
  const shop = '/projects/shop/services/web'
  const commit = 'c'.repeat(40)
  const reason =
    'This push changed nothing that matches the watch paths of this app, so it was not deployed.'
  const deployment = {
    webhook_url: 'https://kloud.example.test/api/hooks/github/1',
    webhook_mode: 'app',
    webhook_error: null,
    webhook_checked: '2027-01-01T00:00:00Z',
    webhook_seen: '2027-01-01T00:01:00Z',
    auto_deploy: null,
    app_hook: 'https://kloud.example.test/api/hooks/github/2',
    app_ready: true,
    app_settings: null,
    config: { enabled: true, branch: 'main' },
  }
  const { calls } = await workspace(page, {
    answers: {
      'GET /projects/shop/applications/web/deployment': deployment,
      [`PUT ${shop}/automatic-deployment`]: { enabled: false },
      [`GET ${shop}/configuration`]: {
        compose_targets: {},
        revisions: [{ id: revision, created: '2027-01-01T00:00:00Z' }],
        runs: [
          {
            id: '70000000-0000-4000-8000-000000000001',
            revision,
            status: 'skipped',
            commit,
            commit_url: null,
            created: '2027-01-01T00:00:00Z',
            started: null,
            finished: '2027-01-01T00:00:00Z',
            log: reason,
            artifacts: null,
            steps: [],
            reason,
          },
        ],
        can_reveal: true,
        needs_deployment: false,
      },
      [`GET ${shop}/configuration/${revision}`]: {
        connector_id: cloud,
        source: {
          type: 'github',
          config: {
            connector_id: cloud,
            container_name: 'kloud-shop-web',
            connection_id: home,
            repository_id: '1',
            provider_url: 'https://github.com',
            repository: 'team/mono',
            branch: 'main',
            kind: 'dockerfile',
            build_file: 'Dockerfile',
            context: '.',
            service: 'app',
            enabled: true,
          },
        },
        runtime: {
          environment: {},
          ports: [],
          volumes: [],
          networks: [],
          restart: 'unless-stopped',
        },
      },
      'GET /projects/shop/git-connections': [],
    },
  })
  await page.goto('/projects/shop/applications/web?tab=settings')
  const pushes = page.getByRole('switch', {
    name: 'Deploy when something is pushed',
  })
  await expect(pushes).toBeChecked()
  await expect(page.locator('main')).toContainText(
    'Pushes to main deploy on their own.',
  )
  await expect(page.getByText('Add the webhook yourself')).toHaveCount(0)
  await pushes.click()
  await expect.poll(() => calls.length).toBe(1)
  expect(calls[0]).toMatchObject({
    method: 'PUT',
    path: `${shop}/automatic-deployment`,
    body: { enabled: false },
  })

  const files = page.getByLabel('Only deploy a push when these files change')
  await files.click()
  await page.keyboard.type('apps/web/**')
  await page.keyboard.press('Enter')
  await page.keyboard.type('!**/*.md')
  await expect(files).toHaveValue('apps/web/**\n!**/*.md')
  await page.getByRole('button', { name: 'Save for later' }).click()
  await expect.poll(() => calls.length).toBe(2)
  expect(calls[1]!.body.config.source.config.watch_paths).toEqual([
    'apps/web/**',
    '!**/*.md',
  ])
})

test('a push that never arrives is explained, and an older GitHub App can be changed', async ({
  page,
}) => {
  const shop = '/projects/shop/services/web'
  await workspace(page, {
    answers: {
      'GET /projects/shop/applications/web/deployment': {
        webhook_url: 'http://localhost:5173/api/hooks/github/1',
        webhook_mode: 'unconfigured',
        webhook_error: 'GitHub cannot reach Kloud at http://localhost:5173.',
        webhook_checked: null,
        webhook_seen: null,
        auto_deploy: true,
        app_hook: 'https://kloud.example.test/api/hooks/github/2',
        app_ready: false,
        app_settings: 'https://github.com/settings/apps/kloud',
        config: { enabled: false, branch: 'main' },
      },
      [`GET ${shop}/configuration/${revision}`]: {
        connector_id: cloud,
        source: {
          type: 'github',
          config: {
            connector_id: cloud,
            container_name: 'kloud-shop-web',
            connection_id: home,
            repository_id: '1',
            repository: 'team/mono',
            branch: 'main',
            kind: 'dockerfile',
            build_file: 'Dockerfile',
            context: '.',
            service: 'app',
            enabled: true,
          },
        },
        runtime: {
          environment: {},
          ports: [],
          volumes: [],
          networks: [],
          restart: 'unless-stopped',
        },
      },
      'GET /projects/shop/git-connections': [],
    },
  })
  await page.goto('/projects/shop/applications/web?tab=settings')
  await expect(page.locator('main')).toContainText('Pushes do not arrive')
  await expect(page.locator('main')).toContainText('GitHub cannot reach Kloud')
  await expect(
    page.getByRole('link', { name: 'Open the app on GitHub' }),
  ).toHaveAttribute('href', 'https://github.com/settings/apps/kloud')
})

test('new variables only need a restart if the build uses none', async ({
  page,
}) => {
  const service = '/projects/shop/services/web'
  const history = (fixed: string[], needs_deployment = false) => ({
    compose_targets: {},
    revisions: [{ id: revision, created: new Date().toISOString() }],
    runs: [],
    can_reveal: true,
    needs_deployment,
    restart: { possible: true, used: [], fixed },
  })
  const git = {
    connector_id: cloud,
    source: {
      type: 'github',
      config: {
        connector_id: cloud,
        container_name: 'web',
        repository: 'team/web',
        branch: 'main',
        kind: 'dockerfile',
        build_file: 'Dockerfile',
        context: '.',
      },
    },
    runtime: {
      environment: { KEY: 'old' },
      ports: [],
      volumes: [],
      networks: [],
      restart: 'unless-stopped',
    },
  }
  const answers = (fixed: string[], waiting?: boolean) => ({
    [`GET ${service}/configuration`]: history(fixed, waiting),
    [`GET ${service}/configuration/${revision}`]: git,
  })
  const { calls } = await workspace(page, { answers: answers([]) })
  await page.goto('/projects/shop/applications/web?tab=variables')
  const restart = page.getByRole('button', { name: 'Save and restart' })
  await expect(
    page.getByRole('button', { name: 'Save and deploy' }),
  ).toHaveCount(0)
  await expect(restart).toHaveCount(0)
  await page
    .getByLabel(/^Value/)
    .first()
    .fill('new')
  await restart.click()
  await expect
    .poll(() => calls.find((call) => call.path === `${service}/deploy`)?.body)
    .toMatchObject({ revision, restart: true })

  // The Dockerfile asks for it.
  await page.unrouteAll()
  await workspace(page, { answers: answers(['KEY']) })
  await page.reload()
  await page
    .getByLabel(/^Value/)
    .first()
    .fill('new')
  await expect(page.getByText(/KEY is used while building/)).toBeVisible()
  await expect(restart).toHaveCount(0)

  // Saved earlier, and not live yet.
  await page.unrouteAll()
  const saved = await workspace(page, { answers: answers([], true) })
  await page.goto('/projects/shop/applications/web')
  await page.getByRole('button', { name: 'Restart with new variables' }).click()
  await expect
    .poll(() => saved.calls[0]?.body)
    .toMatchObject({ revision, restart: true })
})

test('a running deployment can be cancelled, and then shows that it stops', async ({
  page,
}) => {
  const service = '/projects/shop/services/web'
  const run = '60000000-0000-4000-8000-000000000002'
  let cancelling = false
  const { calls } = await workspace(page, {
    answers: {
      [`GET ${service}/configuration`]: () => ({
        compose_targets: {},
        revisions: [{ id: revision, created: new Date().toISOString() }],
        runs: [
          {
            id: run,
            revision,
            status: 'running',
            created: new Date().toISOString(),
            started: new Date().toISOString(),
            finished: null,
            log: '',
            cancellable: !cancelling,
            cancelling,
          },
        ],
        can_reveal: true,
        needs_deployment: false,
      }),
      [`POST ${service}/runs/${run}/cancel`]: () => {
        cancelling = true
        return { cancelled: false, cancelling }
      },
    },
  })
  await page.goto('/projects/shop/applications/web?tab=deployments')
  const cancel = page.getByRole('button', { name: /^Cancel/ }).first()
  await cancel.click()
  await expect
    .poll(() => calls.map((call) => call.path))
    .toContain(`${service}/runs/${run}/cancel`)
  await expect(page.getByText(/Cancelling/).first()).toBeVisible()
})

test('the log of a database is shown as it happens', async ({ page }) => {
  const store = '/projects/shop/databases/40000000-0000-4000-8000-000000000001'
  const detail = (live_logs: boolean) => ({
    id: store.split('/').pop(),
    name: 'Data',
    slug: 'data',
    engine: 'postgres',
    version: '17.6',
    connector_id: cloud,
    state: 'ready',
    jobs: [],
    archives: [],
    policies: [],
    runtime: { state: 'running' },
    live_logs,
    public: null,
  })
  const ask = page.getByRole('button', { name: 'Read the database log' })
  const log = page.getByLabel('Log of Data')
  await workspace(page, { answers: { [`GET ${store}`]: detail(true) } })
  await page.route(`**/api${store}/logs*`, (route) =>
    route.fulfill({
      contentType: 'text/event-stream',
      body: [[], ['starting'], ['ready for connections']]
        .map((texts) =>
          texts.map((text) => ({ at: '2027-01-02T09:30:39Z', text })),
        )
        .map((entries) => `data: ${JSON.stringify({ entries })}\n\n`)
        .join(''),
    }),
  )
  await page.goto(`${store}?tab=logs`)
  await expect(log).toContainText('ready for connections')
  await expect(ask).toHaveCount(0)
  await page.getByLabel('Find in the log').fill('ready')
  await expect(log).not.toContainText('starting')

  // A server without live logs is still asked each time.
  await page.unrouteAll()
  await workspace(page, { answers: { [`GET ${store}`]: detail(false) } })
  await page.reload()
  await expect(ask).toBeVisible()
  await expect(log).toHaveCount(0)
})
