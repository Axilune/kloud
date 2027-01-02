import { test, expect } from '@playwright/test'

for (const storageAvailable of [true, false]) {
  test(`enrollment continues to login with storage ${storageAvailable ? 'available' : 'blocked'}`, async ({
    page,
  }) => {
    if (!storageAvailable) {
      await page.addInitScript(() => {
        Storage.prototype.setItem = () => {
          throw new Error('Storage disabled')
        }
        Storage.prototype.getItem = () => {
          throw new Error('Storage disabled')
        }
      })
    }
    await page.route('**/api/**', (route) => {
      const path = new URL(route.request().url()).pathname
      if (path.endsWith('/auth/me'))
        return route.fulfill({
          status: 401,
          json: { error: 'Sign in required' },
        })
      return route.fulfill({
        json: path.endsWith('/auth/invitation')
          ? {
              username: 'invited-member',
              name: 'invited-member',
              email: null,
              existing_account: false,
              organization: { slug: 'default', name: 'Example' },
            }
          : path.endsWith('/auth/setup')
            ? { required: false }
            : { ok: true },
      })
    })
    await page.goto('/enroll#' + 't'.repeat(43))
    await page.getByLabel('Username', { exact: true }).waitFor()
    await page
      .getByLabel('Password', { exact: true })
      .fill('a secure new password')
    await page
      .getByLabel('Confirm password', { exact: true })
      .fill('a secure new password')
    await page
      .getByRole('button', { name: 'Set password', exact: true })
      .click()
    await page.getByRole('link', { name: 'Continue to sign in' }).click()
    const username = page.getByLabel('Email address', { exact: true })
    await expect(username).toHaveValue(storageAvailable ? 'invited-member' : '')
    await expect(page.getByLabel('Password', { exact: true })).toHaveValue('')
    if (storageAvailable) {
      await page.reload()
      await expect(username).toHaveValue('invited-member')
    }
    await username.fill('another-account')
    await expect(username).toHaveValue('another-account')
  })
}
