import { expect, test } from '@playwright/test'
import { CUSTOMER_EMAIL, loginViaUi } from './helpers'

/**
 * Scenario 5: the customer requests a password reset through the UI.
 *
 * The customer opens «Восстановление пароля» (from the login page's «Восстановить»
 * link), enters a registered email and submits. In dev mode the backend writes
 * the reset token to the log instead of sending email, so the UI-level
 * assertion is that the instruction screen is shown.
 */
test('customer requests password reset through the UI', async ({ page }) => {
  await loginViaUi(page, CUSTOMER_EMAIL, 'customer')

  await page.goto('/forgot-password')
  await expect(page.getByRole('heading', { name: 'Восстановление пароля' })).toBeVisible()

  await page.getByLabel('Email').fill(CUSTOMER_EMAIL)
  await page.getByRole('button', { name: 'Отправить инструкцию' }).click()

  await expect(
    page.getByText('Инструкция по восстановлению пароля отправлена на указанный email.')
  ).toBeVisible()
})
