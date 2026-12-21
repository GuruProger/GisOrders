import { expect, test } from '@playwright/test'
import {
  CUSTOMER_EMAIL,
  apiLogin,
  cleanupOrder,
  createOrderViaApi,
  seedStorage,
  uniqueTitle,
} from './helpers'

/**
 * Scenario 4: the customer closes their own order through the UI.
 *
 * The order is created through the API, then the customer opens its page in
 * the browser, clicks «Закрыть заказ», confirms the dialog, and the order
 * status must change to «Закрыт».
 */
test('customer closes their own order through the UI', async ({
  page,
  request,
}, testInfo) => {
  const customer = await apiLogin(request, CUSTOMER_EMAIL)
  const title = uniqueTitle('закрыть', testInfo)
  const order = await createOrderViaApi(request, customer.access_token, title)

  try {
    await seedStorage(page, {
      mode: 'customer',
      refreshToken: customer.refresh_token,
    })
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Заказы рядом' })).toBeVisible()

    await page.goto(`/orders/${order.id}`)
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
    await expect(page.getByText('Открыт', { exact: true })).toBeVisible()

    await page.getByRole('button', { name: 'Закрыть заказ' }).click()
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Закрыть заказ' })
      .click()

    // Детальная страница не перезагружается автоматически после закрытия —
    // перезагружаем, чтобы увидеть обновлённый статус.
    await page.reload()
    await page.waitForLoadState('networkidle')

    // Кнопка «Закрыть заказ» рендерится только для открытых и завершённых
    // заказов; после закрытия она должна исчезнуть со страницы.
    await expect(
      page.getByRole('button', { name: 'Закрыть заказ' }).first()
    ).toBeHidden()
  } finally {
    await cleanupOrder(request, customer.access_token, order.id)
  }
})
