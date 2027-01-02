import type { Page } from '@playwright/test'

/** Answers every API request of a page, so these tests need no server. */
export const cloud = '20000000-0000-4000-8000-000000000001'
export const home = '20000000-0000-4000-8000-000000000002'
export const space = '30000000-0000-4000-8000-000000000001'
export const database = '40000000-0000-4000-8000-000000000001'
export const password = 'made-up-password-of-a-test'
const invited = '10000000-0000-4000-8000-000000000002'
export const revision = '50000000-0000-4000-8000-000000000001'
const now = new Date().toISOString()
const capabilities = [
  ...['runtime', 'deploy', 'rollout-v1', 'static-v1', 'restricted-v1'],
  ...['proxy', 'certificates-v1', 'postgres', 'database-public-v1'],
]
const host = (id: string, name: string) => ({
  id,
  name,
  host: 'docker-host',
  seen: now,
  created_at: now,
  discovery: false,
  revoked: false,
  capabilities,
  public_addresses: null,
  agent_status: null,
})
export const app = (slug: string, name: string, more: object = {}) => ({
  type: 'service',
  project: 'shop',
  slug,
  name,
  tag: null,
  kind: 'Docker image',
  state: 'running',
  deployment: 'succeeded',
  deployed: now,
  addresses: [],
  servers: ['Cloud'],
  memory: 10_000_000,
  memory_limit: null,
  memory_warning: null,
  volumes: [],
  cpu: 0,
  trend: [],
  can_deploy: true,
  ...more,
})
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
const config = {
  connector_id: cloud,
  source: { type: 'image', image: 'nginx:stable-alpine' },
  runtime: {
    environment: {},
    ports: [],
    volumes: [],
    networks: [],
    restart: 'unless-stopped',
  },
  deployment: {
    strategy: 'stop-first',
    allowDowntime: true,
    compatibilityReviewed: false,
    stopGraceSeconds: 10,
    readiness: { dockerHealth: true, timeoutSeconds: 60, intervalSeconds: 2 },
  },
}

const moves = {
  current: null,
  copies: [],
  back: null,
  servers: [{ id: home, name: 'Home' }],
}
export interface Call {
  method: string
  path: string
  body: any
}

export async function workspace(
  page: Page,
  {
    friend = false,
    answers = {},
  }: {
    friend?: boolean
    /** By "METHOD /path"; a function gets the body of the request. */
    answers?: Record<string, unknown>
  } = {},
) {
  const calls: Call[] = []
  const shop = `/projects/shop/services/web`
  const store = `/projects/shop/databases/${database}`
  const data: Record<string, unknown> = {
    'GET /auth/me': {
      id: '10000000-0000-4000-8000-000000000001',
      username: friend ? 'friend' : 'owner',
      name: friend ? 'Sam' : 'Dana',
      email: friend ? 'sam@example.test' : 'dana@example.test',
      admin: !friend,
      capabilities: [],
      organization_member: true,
    },
    'GET /apps': friend
      ? {
          can_create_project: false,
          spaces: [{ id: space, name: "Friend's space" }],
          projects: [project('wiki', 'Wiki', { standalone: true, space })],
          apps: [app('wiki', 'Wiki', { project: 'wiki' })],
        }
      : {
          can_create_project: true,
          spaces: [],
          projects: [project('shop', 'Shop')],
          apps: [
            app('web', 'Web', { tag: 'Websites' }),
            app('worker', 'Worker'),
            app('data', 'Data', {
              type: 'database',
              id: database,
              kind: 'PostgreSQL',
            }),
          ],
        },
    'GET /apps/hosts': [host(cloud, 'Cloud'), host(home, 'Home')],
    'GET /connectors': [host(cloud, 'Cloud'), host(home, 'Home')],
    'GET /appearance': { default_width: 'comfortable', own_width: null },
    'GET /mesh': { nodes: [], containers: [], services: [], devices: [] },
    'GET /spaces': {
      can_manage: !friend,
      spaces: friend
        ? [
            {
              id: space,
              name: "Friend's space",
              limits: { trusted: true, servers: [], domains: [] },
              servers: [{ id: cloud, name: 'Cloud' }],
              used: { memory_mb: 0, cpus: 0 },
              members: [],
              projects: [],
            },
          ]
        : [],
    },
    'GET /admin/users': [
      {
        id: invited,
        username: 'new@example.test',
        name: 'new',
        email: 'new@example.test',
        admin: false,
        capabilities: [],
        disabled: false,
        invited: true,
        enrolled: false,
        projects: [],
      },
    ],
    'GET /projects/shop/applications/web': {
      slug: 'web',
      name: 'Web',
      type: 'application',
      can_update: true,
      can_deploy: true,
    },
    'GET /projects/shop/hosts': [host(cloud, 'Cloud'), host(home, 'Home')],
    [`GET ${shop}/domains`]: [],
    [`GET ${shop}/server-move`]: moves,
    [`GET ${store}/server-move`]: moves,
    [`GET ${shop}/configuration`]: {
      compose_targets: {},
      revisions: [{ id: revision, created: now }],
      runs: [],
      can_reveal: true,
      needs_deployment: false,
    },
    [`GET ${shop}/configuration/${revision}`]: config,
    [`PUT ${shop}/configuration`]: { id: revision },
    'GET /projects/shop/databases': {
      can_create: true,
      can_restore: true,
      can_destinations: true,
      can_manage_access: true,
      resources: [
        {
          id: database,
          slug: 'data',
          name: 'Data',
          connector_id: cloud,
          engine: 'postgres',
          version: '17.6',
          state: 'ready',
          created: now,
          permissions: {
            read: true,
            manage: true,
            backup: true,
            restore: true,
            destinations: true,
            reveal: true,
          },
        },
      ],
    },
    [`GET ${store}`]: {
      id: database,
      name: 'Data',
      slug: 'data',
      engine: 'postgres',
      version: '17.6',
      connector_id: cloud,
      state: 'ready',
      jobs: [],
      archives: [],
      policies: [],
      runtime: { state: 'running', health: 'healthy', seen: now, stale: false },
      public: null,
    },
    [`GET ${store}/public`]: { public: null },
    [`GET ${store}/credentials`]: {
      engine: 'postgres',
      username: 'kloud',
      database: 'app',
      password,
      hostname: 'kloud-postgres-data',
      port: 5432,
      network: 'kloud-db-shop',
      public: null,
    },
    'GET /deployments': {
      deployments: [
        {
          id: '60000000-0000-4000-8000-000000000001',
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
          commit: null,
          message: null,
          manual: true,
          actor: 'owner',
          can_deploy: true,
        },
      ],
      more: false,
      servers: [{ id: cloud, name: 'Cloud VPS' }],
    },
    'GET /projects/shop/ended': {
      kept: { count: 20, days: 14 },
      watching: true,
      ends: [],
    },
    ...answers,
  }
  await page.route('**/api/**', (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace(/^\/api/, '')
    const method = request.method()
    const body = request.postDataJSON()
    if (method !== 'GET') calls.push({ method, path, body })
    const found = data[`${method} ${path}`]
    const answer = typeof found === 'function' ? found(body) : found
    return route.fulfill({
      json: answer ?? (method === 'GET' ? [] : { ok: true }),
    })
  })
  return { calls, app: shop, database: store, invited }
}
