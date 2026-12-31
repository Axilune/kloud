import { test, expect, type Page } from '@playwright/test'

const host = '11111111-1111-4111-8111-111111111111'
const home = '33333333-3333-4333-8333-333333333333'
const connection = '22222222-2222-4222-8222-222222222222'
interface Call {
  path: string
  method: string
  body: any
}
async function open(
  page: Page,
  address: string,
  replies: Record<string, any>,
): Promise<Call[]> {
  const calls: Call[] = []
  await page.route('**/api/**', async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname.replace('/api', ''),
      method = request.method()
    if (method !== 'GET')
      calls.push({ path, method, body: request.postDataJSON() })
    const reply = replies[`${method} ${path}`]
    const json =
      typeof reply === 'function'
        ? reply()
        : (reply ??
          {
            '/auth/me': { id: 'owner', username: 'Owner', admin: true },
            '/projects': [{ slug: 'demo', name: 'Demo' }],
          }[path] ??
          (path.endsWith('/deployment') ? null : []))
    return route.fulfill({ json })
  })
  await page.goto(address)
  return calls
}

test('an SSH repository without a Dockerfile gets one, and no auto-deploy', async ({
  page,
}) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  const saved: any[] = []
  const git = `/projects/demo/git-connections`
  const calls = await open(
    page,
    '/projects/demo/applications/web?setup=repository',
    {
      'GET /projects/demo/applications/web': {
        name: 'Web',
        type: 'application',
        can_deploy: true,
      },
      'GET /projects/demo/services/web/configuration': {
        revisions: [],
        runs: [],
      },
      'GET /projects/demo/hosts': [
        {
          id: host,
          name: 'Production',
          seen: new Date().toISOString(),
          capabilities: ['deploy', 'static-v1'],
        },
      ],
      [`GET ${git}`]: () => saved,
      [`POST ${git}`]: () => {
        saved.push({
          id: connection,
          name: 'org/web',
          provider: 'git',
          origin: 'ssh://git@github.com',
          owner: 'owner',
          identity: {},
        })
        return {
          id: connection,
          url: 'ssh://git@github.com/org/web',
          public_key: 'ssh-ed25519 AAAA kloud',
        }
      },
      [`POST ${git}/${connection}/repository`]: {
        id: 'r',
        name: 'org/web',
        url: 'ssh://git@github.com/org/web',
        default_branch: 'main',
        private: true,
      },
      [`GET ${git}/${connection}/branches`]: {
        branches: [{ name: 'main', commit: 'a'.repeat(40) }],
        next_page: null,
      },
      [`POST ${git}/${connection}/inspect`]: {
        evidence: ['Next.js detected in the selected app.'],
        warnings: [],
        dockerfile: 'x',
        framework: 'next',
        manager: 'pnpm',
        committed: false,
        message: 'Dockerfile is not in the repository yet.',
        commit: 'a'.repeat(40),
        options: [],
      },
      [`POST ${git}/${connection}/dockerfile`]: { commit: 'b'.repeat(40) },
      'PUT /projects/demo/services/web/configuration': { id: 'revision' },
    },
  )
  await page.getByLabel('Setup method').selectOption('address')
  await page.getByRole('button', { name: 'Add connection' }).click()
  await page
    .getByLabel('Repository address', { exact: true })
    .fill('git@github.com:org/web.git')
  await expect(page.getByLabel('SSH private key (optional)')).toBeVisible()
  await page.getByRole('button', { name: 'Add repository' }).click()
  await expect(page.getByLabel('Deploy key')).toHaveValue(
    'ssh-ed25519 AAAA kloud',
  )
  expect(calls[0]!.body).toMatchObject({
    provider: 'git',
    url: 'git@github.com:org/web.git',
  })
  await page.getByRole('button', { name: 'I added the key, continue' }).click()

  await expect(page.getByLabel('App type')).toHaveValue('next')
  await expect(page.getByLabel('Package manager')).toHaveValue('pnpm')
  await expect(page.getByLabel('Dockerfile', { exact: true })).toHaveValue(
    /pnpm install --frozen-lockfile/,
  )
  await expect(
    page.getByText('This repository is deployed manually.'),
  ).toBeVisible()
  await expect(
    page.getByText('Automatically deploy signed pushes'),
  ).toHaveCount(0)

  await page.getByRole('button', { name: 'Copy AI prompt' }).click()
  await expect(page.getByText('Prompt copied.')).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
    'Write a production Dockerfile for this repository (org/web)',
  )

  await page.getByLabel('App type').selectOption('svelte')
  await page.getByRole('button', { name: 'Use for this service' }).click()
  await page.getByRole('button', { name: 'Save draft', exact: true }).click()
  await expect
    .poll(() => calls.find((call) => call.path.endsWith('/configuration')))
    .toBeTruthy()
  const source = calls.find((call) => call.path.endsWith('/configuration'))!
    .body.config.source.config
  expect(source).toMatchObject({
    kind: 'dockerfile',
    repository: 'org/web',
    enabled: false,
  })
  expect(source.dockerfile).toContain('CMD ["node","build"]')

  await page.getByRole('button', { name: 'Commit to main' }).click()
  await expect
    .poll(() => calls.find((call) => call.path.endsWith('/dockerfile'))?.body)
    .toMatchObject({ branch: 'main', path: 'Dockerfile' })
})

test('servers join the private network and share a service', async ({
  page,
}) => {
  const node = {
    id: host,
    name: 'VPS',
    host: 'vps',
    supported: true,
    online: true,
    suggested: '203.0.113.5',
    enabled: false,
    address: null as string | null,
    endpoint: null as string | null,
    error: null,
    reporting: false,
    connected: [] as string[],
  }
  const nas = {
    ...node,
    id: home,
    name: 'Home',
    enabled: true,
    reporting: true,
    address: '100.127.0.2',
    connected: ['VPS'],
  }
  const services: any[] = []
  const tunnels: any[] = []
  const calls = await open(page, '/admin/network', {
    'GET /mesh': () => ({
      nodes: [node, nas],
      services,
      tunnels,
      containers: [
        { connector_id: home, name: 'mc', image: 'itzg/minecraft-server' },
      ],
    }),
    'POST /tunnels': () => {
      tunnels.push({
        id: 't',
        name: 'Minecraft (Java)',
        connector_id: home,
        entry_connector: host,
        target: { kind: 'container', container: 'mc', port: 25565 },
        entry: { kind: 'port', protocol: 'tcp', port: 25565 },
        public_address: '203.0.113.5',
        error: null,
        reporting: true,
        open: true,
        certificate: null,
      })
      return { id: 't' }
    },
    [`PUT /mesh/nodes/${host}`]: () => {
      Object.assign(node, { enabled: true, endpoint: '203.0.113.5' })
      return { saved: true }
    },
    'POST /mesh/services': () => {
      services.push({
        id: connection,
        name: 'Home storage',
        port: 9000,
        connector_id: home,
        target: { kind: 'address', host: '192.168.1.20', port: 9000 },
        error: null,
      })
      return { id: connection }
    },
  })
  await expect(page.getByText('Connected to VPS')).toBeVisible()
  await page.getByRole('button', { name: 'Add to network' }).click()
  await expect(page.getByText('Waiting for the server')).toBeVisible()
  expect(calls[0]).toMatchObject({ body: { endpoint: '203.0.113.5' } })
  await page.getByLabel('Name', { exact: true }).fill('Home storage')
  await page.getByLabel('Runs on', { exact: true }).selectOption(home)
  await page.getByLabel('Address', { exact: true }).fill('192.168.1.20')
  await page.getByLabel('Service port').fill('9000')
  await page.getByLabel('Port in the network').fill('9000')
  await page.getByRole('button', { name: 'Share service' }).click()
  await expect(
    page.getByText('kloud-mesh:9000 to 192.168.1.20:9000 on Home'),
  ).toBeVisible()
  expect(calls[1]!.body).toEqual({
    name: 'Home storage',
    connector_id: home,
    port: 9000,
    target: { kind: 'address', host: '192.168.1.20', port: 9000 },
  })

  // Both presets need nothing but a click, once the server is chosen.
  await page.getByLabel('What to open').selectOption('jellyfin')
  await expect(page.getByLabel('Port inside the container')).toHaveValue('8096')
  await expect(page.getByLabel('Domain', { exact: true })).toBeVisible()
  await page.getByLabel('What to open').selectOption('minecraft')
  await expect(page.getByLabel('Public port')).toHaveValue('25565')
  await page.getByLabel('Send visitor addresses').click()
  await page.getByRole('button', { name: 'Open tunnel' }).click()
  await expect(page.getByText('203.0.113.5:25565 (TCP)')).toBeVisible()
  await expect(page.getByText('From VPS to mc:25565 on Home')).toBeVisible()
  expect(calls[2]!.body).toEqual({
    name: 'Minecraft (Java)',
    connector_id: home,
    entry_connector: host,
    target: { kind: 'container', container: 'mc', port: 25565 },
    entry: { kind: 'port', protocol: 'tcp', port: 25565, proxy_protocol: true },
  })
})

test('a website goes through Cloudflare and a laptop joins the network', async ({
  page,
}) => {
  const node = {
    id: host,
    name: 'VPS',
    host: 'vps',
    supported: true,
    cloudflare: true,
    online: true,
    suggested: null,
    enabled: true,
    address: '100.127.0.1',
    endpoint: '203.0.113.5',
    error: null,
    reporting: true,
    connected: [],
  }
  const calls = await open(page, '/admin/network', {
    'GET /mesh': {
      nodes: [
        node,
        { ...node, id: home, name: 'Bot host', enabled: false, address: null },
      ],
      services: [],
      tunnels: [],
      devices: [],
      containers: [],
      zones: [{ id: connection, name: 'example.com' }],
    },
    'POST /tunnels': { id: 't' },
    'POST /mesh/devices': { id: 'd', config: '[Interface]\nPrivateKey = x\n' },
    'POST /mesh/services': { id: 's' },
  })
  // A server outside the network can only use Cloudflare.
  await page.getByLabel('What to open').selectOption('web')
  await page.getByLabel('Tunnel name').fill('Bot')
  await page.getByLabel('It runs on').selectOption(home)
  await page.getByLabel('How it runs there').selectOption('server')
  await page.getByLabel('Its port').fill('3000')
  await expect(page.getByLabel('Visitors connect to')).toHaveValue('cloudflare')
  await page.getByLabel('Domain', { exact: true }).fill('bot.other.org')
  await page.getByRole('button', { name: 'Open tunnel' }).click()
  await expect(
    page.getByText('Use a name in one of your Cloudflare domains: example.com'),
  ).toBeVisible()
  await page.getByLabel('Domain', { exact: true }).fill('bot.example.com')
  await page.getByRole('button', { name: 'Open tunnel' }).click()
  await expect
    .poll(() => calls[0]?.body)
    .toMatchObject({
      connector_id: home,
      entry_connector: home,
      entry: {
        kind: 'cloudflare',
        hostname: 'bot.example.com',
        zone: connection,
      },
    })
  await page.getByRole('button', { name: 'Share the dashboard' }).click()
  await expect
    .poll(() => calls[1]?.body.target)
    .toEqual({
      kind: 'dashboard',
      port: 8080,
    })
  await page.getByLabel('Device name').fill('Laptop')
  await page.getByRole('button', { name: 'Add device' }).click()
  await expect(page.getByAltText('WireGuard configuration code')).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Download configuration' }),
  ).toHaveAttribute('download', 'kloud.conf')
})
