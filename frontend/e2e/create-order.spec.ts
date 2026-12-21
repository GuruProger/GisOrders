import { expect, test } from '@playwright/test'
import {
  CUSTOMER_EMAIL,
  apiLogin,
  localDeadline,
  seedStorage,
  uniqueTitle,
} from './helpers'

/**
 * Scenario 2: a customer publishes an order through the creation form.
 *
 * The form is opened from the header's «Создать заказ» action, the same entry
 * point a customer uses. The order is deleted at the end so repeated runs do
 * not grow the feed.
 */
test('customer creates an order through the form', async ({
  page,
  request,
}, testInfo) => {
  const title = uniqueTitle('заказ', testInfo)
  const customer = await apiLogin(request, CUSTOMER_EMAIL)

  await seedStorage(page, { mode: 'customer', refreshToken: customer.refresh_token })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Заказы рядом' })).toBeVisible()
  await page.getByRole('link', { name: 'Создать заказ' }).click()
  await expect(page).toHaveURL(/\/orders\/new$/)

  await page.getByLabel('Название', { exact: true }).fill(title)
  await page
    .getByLabel('Описание', { exact: true })
    .fill('E2E: спилить берёзу, распилить ствол и вывезти ветки.')
  await page.getByLabel('Цена от', { exact: true }).fill('2000')
  await page.getByLabel('Цена до', { exact: true }).fill('4000')
  await page.getByLabel('Срок', { exact: true }).fill(localDeadline())
  await page.getByLabel('Адрес', { exact: true }).fill('Москва, Тверская улица, 1')
  await page.getByLabel('Порода', { exact: true }).fill('Берёза')
  await page.getByLabel('Высота, м', { exact: true }).fill('12')
  await page.getByLabel('Диаметр, см', { exact: true }).fill('35')

  // Clicking the Leaflet surface sets the order point; without it the form
  // refuses to submit with «Поставьте точку на карте». Click the map's center
  // so the test does not depend on a fixed pixel offset.
  const map = page.locator('.leaflet-container')
  const box = await map.boundingBox()
  if (!box) throw new Error('Leaflet map has no bounding box')
  await map.click({ position: { x: box.width / 2, y: box.height / 2 } })
  await expect(page.locator('.leaflet-marker-icon')).toBeVisible()

  await page.getByRole('button', { name: 'Опубликовать' }).click()

  await expect(page).toHaveURL(/\/orders\/\d+$/)
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
  await expect(page.getByText('Открыт', { exact: true })).toBeVisible()

  // The success toast sits above the mobile bottom nav and overlaps the action
  // row until it hides, so dismiss it before cleaning up.
  await page.getByRole('button', { name: 'Закрыть уведомление' }).click()

  // Clean up through the owner UI so the feed stays free of E2E fixtures.
  // On touch viewports the fixed bottom nav can still cover the row while it
  // is inside the layout viewport, so center it before clicking.
  const deleteButton = page.getByRole('button', { name: 'Удалить', exact: true })
  await expect(deleteButton).toBeVisible()
  await deleteButton.evaluate((element) => element.scrollIntoView({ block: 'center' }))
  await deleteButton.click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Удалить', exact: true })
    .click()
  await expect(page.getByRole('heading', { name: 'Мои заказы' })).toBeVisible()
})
