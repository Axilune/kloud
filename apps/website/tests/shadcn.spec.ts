import { test, expect } from '@playwright/test'

test('invalid form controls expose field errors and clear them after editing', async ({
  page,
}) => {
  await page.route('**/api/auth/setup', (route) =>
    route.fulfill({ json: { required: true } }),
  )
  await page.goto('/login')
  const username = page.getByLabel('Email address', { exact: true })
  await page.getByLabel('Your name', { exact: true }).fill('Dana')
  await page
    .getByRole('button', { name: 'Create Organization Administrator' })
    .click()
  await expect(username).toHaveAttribute('aria-invalid', 'true')
  const errorId = await username.getAttribute('aria-describedby')
  expect(errorId).toBeTruthy()
  await expect(page.locator(`[id="${errorId}"]`)).toHaveAttribute(
    'role',
    'alert',
  )
  await expect(username.locator('..')).toHaveAttribute('data-invalid', 'true')
  await username.fill('administrator@example.com')
  await expect(username).not.toHaveAttribute('aria-invalid', 'true')
  await expect(page.locator(`[id="${errorId}"]`)).toHaveCount(0)
})
