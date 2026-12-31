import { test, expect, type Page } from '@playwright/test'

const host = '11111111-1111-4111-8111-111111111111'
const connection = '22222222-2222-4222-8222-222222222222'
async function service(page: Page, setup: string, extra: Record<string, any>) {
  const calls: { path: string; method: string; body: any }[] = []
  await page.route('**/api/**', async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      path = url.pathname.replace('/api/projects/demo', ''),
      method = request.method()
    if (method !== 'GET')
      calls.push({
        path: path + url.search,
        method,
        body: request.headers()['content-type']?.includes('json')
          ? request.postDataJSON()
          : request.postData(),
      })
    const reply = extra[`${method} ${path}`]
    if (reply !== undefined)
      return route.fulfill({
        json: typeof reply === 'function' ? reply() : reply,
      })
    const json: any = {
      '/api/auth/me': { id: 'owner', username: 'Owner', admin: true },
      '/api/projects': [
        { slug: 'demo', name: 'Demo' },
        { slug: 'other', name: 'Other' },
      ],
      '/applications/web': {
        name: 'Web',
        type: 'application',
        can_deploy: true,
      },
      '/services/web/configuration': { revisions: [], runs: [] },
      '/hosts': [
        {
          id: host,
          name: 'Production',
          seen: new Date().toISOString(),
          capabilities: ['deploy', 'static-v1'],
        },
      ],
    }[path]
    return route.fulfill({
      json: json ?? (path.endsWith('/deployment') ? null : []),
    })
  })
  await page.goto(`/projects/demo/applications/web?setup=${setup}`)
  return calls
}

test('files are uploaded, listed and published as a static site', async ({
  page,
}) => {
  const files: any[] = []
  const calls = await service(page, 'upload', {
    'GET /services/web/files': () => ({ files }),
    'PUT /services/web/files/content': () => {
      files.push({
        path: 'index.html',
        size: 11,
        updated: new Date().toISOString(),
      })
      return {}
    },
    'POST /services/web/files/release': { id: connection, files: 1 },
    'PUT /services/web/configuration': { id: 'revision' },
    'POST /services/web/deploy': { id: 'run' },
  })
  await expect(page.getByText('No files uploaded yet.')).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Publish site', exact: true }),
  ).toBeDisabled()
  await page.getByLabel('Site files to upload').setInputFiles({
    name: 'index.html',
    mimeType: 'text/html',
    buffer: Buffer.from('<h1>hi</h1>'),
  })
  await expect(
    page.getByRole('cell', { name: 'index.html', exact: true }),
  ).toBeVisible()
  expect(calls[0]).toMatchObject({
    path: '/services/web/files/content?path=index.html',
    method: 'PUT',
    body: '<h1>hi</h1>',
  })
  await expect(page.getByLabel('Deployment host')).toHaveValue(host)
  await page.getByLabel('Single-page app: serve index.html').click()
  await page.getByRole('button', { name: 'Publish site', exact: true }).click()
  await expect(page.getByText('Deployment queued.')).toBeVisible()
  expect(
    calls.find((call) => call.path.endsWith('/configuration'))!.body.config,
  ).toMatchObject({
    connector_id: host,
    source: { type: 'static', release: connection, spa: true },
  })
  expect(
    calls.find((call) => call.path.endsWith('/deploy'))!.body.revision,
  ).toBe('revision')
})

test('a repository offers what it contains, and its creator can share the connection', async ({
  page,
}) => {
  const git = `/git-connections/${connection}`
  const calls = await service(page, 'repository', {
    'GET /git-connections': [
      {
        id: connection,
        name: 'My GitHub App',
        provider: 'github_app',
        origin: 'https://github.com',
        owner: 'owner',
        identity: { account: 'org', installation_id: 1 },
        shared_projects: ['demo'],
      },
    ],
    [`GET ${git}/repositories`]: {
      repositories: [
        {
          id: '9',
          name: 'org/web',
          url: 'https://github.com/org/web',
          default_branch: 'main',
          private: true,
        },
      ],
      next_page: null,
    },
    [`GET ${git}/branches`]: {
      branches: [{ name: 'main', commit: 'a'.repeat(40) }],
      next_page: null,
    },
    [`POST ${git}/inspect`]: {
      evidence: [],
      warnings: [],
      dockerfile: null,
      committed: true,
      message: 'ok',
      commit: 'a'.repeat(40),
      options: [
        {
          kind: 'compose',
          build_file: 'compose.yaml',
          context: '.',
          app_root: '.',
          reason: 'compose.yaml defines a Compose stack.',
        },
        {
          kind: 'static',
          build_file: 'Dockerfile',
          context: 'dist',
          app_root: '.',
          static: { spa: true, build_command: 'npm ci && npm run build' },
          reason: 'vite builds a static site into dist.',
        },
      ],
    },
    [`PUT ${git}/sharing`]: { saved: true },
    'PUT /services/web/configuration': { id: 'revision' },
  })
  await page.getByLabel('Installation / account').selectOption(connection)
  await page
    .getByRole('button', { name: 'Load repositories', exact: true })
    .click()
  await page.getByLabel('Repository', { exact: true }).selectOption('9')
  const options = page.getByRole('radiogroup', {
    name: 'Found in this repository',
  })
  const compose = options.getByRole('radio', { name: /Docker Compose/ })
  await expect(compose).toHaveAttribute('aria-checked', 'true')
  await options.getByRole('radio', { name: /Static site/ }).click()
  await expect(compose).toHaveAttribute('aria-checked', 'false')
  await expect(page.getByLabel('Build command (optional)')).toHaveValue(
    'npm ci && npm run build',
  )
  await expect(
    page.getByLabel('Folder to publish (repository-relative)'),
  ).toHaveValue('dist')

  await page
    .getByRole('button', { name: 'Connection access and revocation' })
    .click()
  await expect(page.getByLabel('Share with Demo')).toBeChecked()
  await page.getByLabel('Share with Other').click()
  await page.getByRole('button', { name: 'Save sharing', exact: true }).click()
  await expect(page.getByText('Sharing saved.')).toBeVisible()
  expect(calls.find((call) => call.path.endsWith('/sharing'))!.body).toEqual({
    projects: ['demo', 'other'],
  })

  await page.getByRole('button', { name: 'Save draft', exact: true }).click()
  await expect
    .poll(() => calls.find((call) => call.path.endsWith('/configuration')))
    .toBeTruthy()
  expect(
    calls.find((call) => call.path.endsWith('/configuration'))!.body.config
      .source.config,
  ).toMatchObject({
    kind: 'static',
    context: 'dist',
    repository: 'org/web',
    static: { spa: true, build_command: 'npm ci && npm run build' },
  })
})
