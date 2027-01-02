import { test, expect, type Page } from '@playwright/test'

async function openLogin(page: Page, answer: object) {
  const sent: unknown[] = []
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/auth/setup'))
      return route.fulfill({ json: { required: false } })
    if (path.endsWith('/auth/password')) return route.fulfill({ json: answer })
    if (path.endsWith('/auth/factor/verify')) {
      sent.push(route.request().postDataJSON())
      return route.fulfill({ json: { ok: true } })
    }
    return route.fulfill({ status: 401, json: { error: 'Sign in required' } })
  })
  await page.goto('/login?next=/account/security')
  await expect(
    page.getByRole('heading', { name: 'Welcome back' }),
  ).toBeVisible()
  await expect(page.getByText('two-factor')).toHaveCount(0)
  return sent
}
async function signIn(page: Page) {
  await page.getByLabel('Email address', { exact: true }).fill('dana')
  await page.getByLabel('Password', { exact: true }).fill('some password')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
}

test('an account without a second factor continues straight away', async ({
  page,
}) => {
  await openLogin(page, { status: 'authenticated' })
  const left = page.waitForRequest(
    (request) =>
      request.isNavigationRequest() &&
      new URL(request.url()).pathname === '/account/security',
  )
  await signIn(page)
  await left
})

test('an account with a second factor is asked for it after the password', async ({
  page,
}) => {
  const sent = await openLogin(page, {
    status: 'second_factor_required',
    methods: ['totp'],
    emailAvailable: false,
    totpAvailable: true,
    passkeyAvailable: true,
  })
  await signIn(page)
  await expect(
    page.getByRole('heading', { name: 'Confirm it’s you' }),
  ).toBeVisible()
  await expect(
    page.getByRole('radio', { name: 'Recovery code', exact: true }),
  ).toBeVisible()
  await page.getByRole('radio', { name: 'Authenticator app' }).click()
  await page.getByLabel('Authenticator app code').fill('123456')
  const left = page.waitForRequest(
    (request) =>
      request.isNavigationRequest() &&
      new URL(request.url()).pathname === '/account/security',
  )
  await page.getByRole('button', { name: 'Verify code', exact: true }).click()
  await left
  expect(sent).toEqual([{ method: 'totp', code: '123456' }])
})
