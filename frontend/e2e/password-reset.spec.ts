import { expect, test } from '@playwright/test'
import { CUSTOMER_EMAIL, apiLogin, seedStorage } from './helpers'

/**
 * Scenario 5: the customer requests a password reset through the UI.
 *
 * The customer opens «Восстановление пароля» (from the login page's «Восстановить»
 * link), enters a registered email and submits. Password-reset emails are not
 * wired up yet and the backend never writes the reset token to its logs, so the
 * UI-level assertion is that the instruction screen is shown.
 */
test('customer requests password reset through the UI', async ({
  page,
  request,
}) => {
  const customer = await apiLogin(request, CUSTOMER_EMAIL)

  await seedStorage(page, { mode: 'customer', refreshToken: customer.refresh_token })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Заказы рядом' })).toBeVisible()

  await page.goto('/forgot-password')
  await expect(page.getByRole('heading', { name: 'Восстановление пароля' })).toBeVisible()

  await page.getByLabel('Email').fill(CUSTOMER_EMAIL)
  await page.getByRole('button', { name: 'Отправить инструкцию' }).click()

  await expect(
    page.getByText('Инструкция по восстановлению пароля отправлена на указанный email.')
  ).toBeVisible()
})
