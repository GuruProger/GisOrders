import { expect, test } from '@playwright/test'
import { ADMIN_EMAIL, CUSTOMER_EMAIL, loginViaUi } from './helpers'

/**
 * Audit P2: at 400–430 px the role switch, the «Создать заказ» action and the
 * avatar share one row. If they stop fitting, the header must clip rather than
 * push the page into horizontal scrolling.
 */
const WIDTHS = [400, 412, 430] as const

async function horizontalOverflow(page: Parameters<typeof loginViaUi>[0]) {
  return page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }))
}

test.describe('shell header fits narrow phones', () => {
  for (const width of WIDTHS) {
    test(`no horizontal overflow at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await loginViaUi(page, CUSTOMER_EMAIL, 'customer')

      await expect(page.getByRole('link', { name: 'Создать заказ' })).toBeVisible()
      await expect(page.getByRole('radiogroup', { name: 'Режим работы' })).toBeVisible()
      await expect(page.getByRole('link', { name: 'Открыть профиль' })).toBeVisible()

      const overflow = await horizontalOverflow(page)
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth)
    })
  }
})

test('admin header replaces the role switch with a badge and keeps two nav rows in view', async ({
  page,
}) => {
  await page.setViewportSize({ width: 412, height: 800 })
  await loginViaUi(page, ADMIN_EMAIL, 'customer')
  await page.goto('/admin')

  await expect(page.getByText('Администратор', { exact: true })).toBeVisible()
  await expect(page.getByRole('radiogroup', { name: 'Режим работы' })).toHaveCount(0)
  await expect(page.getByRole('list', { name: 'Администрирование' })).toBeVisible()

  const overflow = await horizontalOverflow(page)
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth)
})
