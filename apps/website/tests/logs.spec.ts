import { test, expect, type Page } from '@playwright/test'
import { cloud, workspace } from './fixtures/workspace'

const store = '/projects/shop/databases/40000000-0000-4000-8000-000000000001'
const container = 'c'.repeat(64)
const line = (second: number, text: string, source = 'stdout') => ({
  at: new Date(Date.UTC(2027, 0, 2, 9) + second * 1000).toISOString(),
  source,
  text,
})
/** Opens the page with a log that the test itself writes. */
async function open(page: Page, path: string) {
  await page.addInitScript(() => {
    const Real = window.EventSource
    const opened: any[] = ((window as any).opened = [])
    ;(window as any).EventSource = class extends EventTarget {
      onmessage?: (event: MessageEvent) => void
      onerror?: () => void
      closed = false
      constructor(public url: string) {
        super()
        if (!url.includes('/logs')) return new Real(url) as any
        opened.push(this)
      }
      close() {
        this.closed = true
      }
    }
  })
  await workspace(page, {
    answers: {
      [`GET ${store}`]: {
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
        live_logs: true,
        public: null,
      },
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
      [`GET /connectors/${cloud}/containers`]: [
        {
          connector_id: cloud,
          connector_name: 'cloud',
          container_id: container,
          project: null,
          application: null,
          assignment: null,
          data: {
            name: 'plain',
            state: 'running',
            cpu: 0,
            memory: 1,
            memoryLimit: null,
          },
        },
      ],
      [`GET /connectors/${cloud}/containers/${container}/permissions`]: {
        available: true,
        logs: true,
        lifecycle: true,
        terminal: true,
        configuration: true,
      },
    },
  })
  await page.goto(path)
  return {
    write: (entries: unknown[]) =>
      page.evaluate((entries) => {
        ;(window as any).opened
          .at(-1)
          .onmessage({ data: JSON.stringify({ entries }) })
      }, entries),
    fail: () => page.evaluate(() => (window as any).opened.at(-1).onerror()),
    /** The address of each connection, and whether it was closed. */
    opened: () =>
      page.evaluate(() =>
        (window as any).opened.map((item: any) => [item.url, item.closed]),
      ),
  }
}

test('a log grows without moving what is there', async ({ page }) => {
  const log = await open(page, `${store}?tab=logs`)
  const view = page.getByRole('log')
  await expect(view).toBeVisible()
  await expect.poll(async () => (await log.opened()).length).toBeGreaterThan(0)
  await log.write(
    Array.from({ length: 1990 }, (_, i) =>
      line(i, `line ${i}`, i % 2 ? 'stderr' : 'stdout'),
    ),
  )
  await expect(view).toContainText('line 1989')
  const end = () =>
    view.evaluate((box) => box.scrollHeight - box.scrollTop - box.clientHeight)
  expect(await end()).toBeLessThan(2)

  // Nothing is drawn again when nothing was written.
  await view.evaluate((box) => {
    const seen = ((window as any).changes = [] as string[])
    new MutationObserver((list) =>
      seen.push(...list.map((item) => item.type)),
    ).observe(box, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    })
  })
  await log.write([])
  await page.waitForTimeout(200)
  expect(await page.evaluate(() => (window as any).changes)).toEqual([])
  await log.write([line(1990, 'line 1990')])
  await expect(view).toContainText('line 1990')
  expect(await page.evaluate(() => (window as any).changes)).toEqual([
    'childList',
  ])
  expect(await end()).toBeLessThan(2)

  // Someone reads further up, while the oldest lines go away.
  await view.evaluate((box) => (box.scrollTop = box.scrollHeight / 2))
  await page.waitForTimeout(100)
  const reading = view.getByText('line 1000', { exact: true })
  const before = (await reading.boundingBox())!.y
  await log.write(
    Array.from({ length: 300 }, (_, i) => line(1991 + i, `more ${i}`)),
  )
  await expect(view).toContainText('more 299')
  await expect(view.getByText('line 100', { exact: true })).toHaveCount(0)
  expect(Math.abs((await reading.boundingBox())!.y - before)).toBeLessThan(2)
  expect(await end()).toBeGreaterThan(100)

  // At the end it follows again.
  await view.evaluate((box) => (box.scrollTop = box.scrollHeight))
  await page.waitForTimeout(100)
  await log.write([line(2400, 'Error: the last', 'stderr')])
  await expect(view).toContainText('the last')
  expect(await end()).toBeLessThan(2)

  // The search stays while the log grows.
  await page.getByLabel('Find in the log').fill('needle')
  await expect(view).toContainText('No line matches that.')
  await log.write([line(2401, 'a needle'), line(2402, 'hay')])
  await expect(view).toContainText('a needle')
  await expect(view).not.toContainText('hay')
})

test('a log goes on after a pause and a lost connection', async ({ page }) => {
  const log = await open(page, `${store}?tab=logs`)
  const view = page.getByRole('log')
  await expect.poll(async () => (await log.opened()).length).toBeGreaterThan(0)
  const first = [line(1, 'one'), line(2, 'two', 'stderr')]
  await log.write(first)
  await expect(view).toContainText('two')
  const count = (await log.opened()).length

  await page.getByRole('button', { name: 'Following' }).click()
  expect((await log.opened()).at(-1)![1]).toBe(true)
  await expect(view).toContainText('two')
  await page.getByRole('button', { name: 'Follow', exact: true }).click()
  await expect.poll(async () => (await log.opened()).length).toBe(count + 1)
  expect((await log.opened()).at(-1)![0]).toMatch(/\/logs\?since=\d+\.\d{9}$/)
  await log.write([...first, line(3, 'three')])
  await expect(view).toContainText('three')

  await log.fail()
  await expect(view).toContainText('three')
  await expect(page.getByText('The log stopped.')).toHaveCount(0)
  await expect.poll(async () => (await log.opened()).length).toBe(count + 2)
  await log.fail()
  await expect(page.getByText('The log stopped.')).toBeVisible()
  await expect(view).toContainText('three')
  await expect.poll(async () => (await log.opened()).length).toBe(count + 3)
  await log.write([...first, line(3, 'three'), line(4, 'four')])
  await expect(page.getByText('The log stopped.')).toHaveCount(0)
  expect(await view.locator('[data-line]').allInnerTexts()).toHaveLength(4)
})

test('a container on a server has the same log', async ({ page }) => {
  const log = await open(page, `/servers/${cloud}?tab=containers`)
  await page.getByRole('button', { name: 'Manage plain' }).click()
  const dialog = page.getByRole('dialog')
  const view = dialog.getByRole('log', { name: 'Container logs' })
  await expect(view).toBeVisible()
  await log.write([line(1, 'ready'), line(2, 'Error: no', 'stderr')])
  await expect(view).toContainText('ready')
  if (process.env.SHOTS)
    await page.screenshot({ path: `${process.env.SHOTS}/dialog.png` })
  await dialog.getByRole('button', { name: 'Details', exact: true }).click()
  await expect(view).toHaveCount(0)
  await expect.poll(async () => (await log.opened()).at(-1)![1]).toBe(true)
})
