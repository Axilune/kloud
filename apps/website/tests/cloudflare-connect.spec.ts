import { test, expect } from '@playwright/test'

test('a shared link guides someone from a Cloudflare token to their domains', async ({
  page,
}) => {
  const writes: { path: string; method: string; body: any }[] = []
  let attempts = 0
  await page.route('**/api/**', (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname.replace('/api', ''),
      method = request.method()
    if (method !== 'GET')
      writes.push({ path, method, body: request.postDataJSON() })
    if (path.endsWith('/discover') && ++attempts === 1)
      return route.fulfill({
        status: 503,
        json: { error: 'DNS provider unavailable' },
      })
    const json: any = {
      'GET /auth/me': { id: 'friend', username: 'Friend', admin: false },
      'GET /projects': [
        { slug: 'other', name: 'Not theirs' },
        { slug: 'mine', name: 'Mine', can_manage_access: true },
      ],
      'POST /projects/mine/dns/providers': { id: 'p' },
      'POST /projects/mine/dns/providers/p/discover': [
        { id: 'a', name: 'example.com' },
        { id: 'b', name: 'private.example' },
      ],
      'GET /projects/mine/dns': {
        can_manage_providers: true,
        zones: [
          {
            id: 'a',
            name: 'example.com',
            provider_name: 'Cloudflare',
            origin: 'project',
            account_id: 'acct',
          },
        ],
      },
      'GET /projects/mine/dns/zones/a/records': {
        records: [],
        creation_scopes: [],
      },
    }[`${method} ${path}`]
    return route.fulfill({ json: json ?? (method === 'GET' ? [] : {}) })
  })
  await page.goto('/connect/cloudflare?project=mine')
  const token = new URL(
    (await page
      .getByRole('link', { name: 'Create token in Cloudflare' })
      .getAttribute('href'))!,
  )
  expect(JSON.parse(token.searchParams.get('permissionGroupKeys')!)).toEqual([
    { key: 'zone', type: 'read' },
    { key: 'dns', type: 'edit' },
  ])
  // Only projects this person manages are offered.
  await expect(page.getByLabel('Project').locator('option')).toHaveCount(1)
  await page.getByLabel('Cloudflare token').fill('friend-token')
  await page.getByRole('button', { name: 'Find my domains' }).click()
  await expect(page.getByText('DNS provider unavailable')).toBeVisible()
  await page.getByRole('button', { name: 'Find domains again' }).click()
  await page.getByLabel('private.example').click()
  await page.getByRole('button', { name: 'Use these domains' }).click()
  await page.getByRole('link', { name: 'Manage DNS records' }).click()
  await expect(
    page.getByRole('link', { name: 'Security rules' }),
  ).toHaveAttribute(
    'href',
    'https://dash.cloudflare.com/acct/example.com/security/security-rules',
  )
  // One connection despite the retry, and only the chosen domain.
  expect(writes.map((item) => `${item.method} ${item.path}`)).toEqual([
    'POST /projects/mine/dns/providers',
    'POST /projects/mine/dns/providers/p/discover',
    'POST /projects/mine/dns/providers/p/discover',
    'PUT /projects/mine/dns/providers/p/zones/a/projects/mine',
  ])
})
