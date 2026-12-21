import { expect, test, type APIRequestContext } from '@playwright/test'
import {
  ADMIN_EMAIL,
  CUSTOMER_EMAIL,
  PASSWORD,
  apiLogin,
  loginViaUi,
} from './helpers'

interface RegisteredUser {
  id: number
  email: string
  username: string
}

/**
 * Registers a disposable account through the public API. The unique suffix
 * keeps repeated runs (and both Playwright projects) from colliding, and the
 * admin spec deletes the account at the end.
 */
async function registerThrowawayUser(
  request: APIRequestContext,
): Promise<RegisteredUser> {
  const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const email = `e2e_admin_${suffix}@example.com`
  const username = `e2e_admin_${suffix}`

  const response = await request.post('/api/v1/users/register', {
    data: { email, username, password: PASSWORD },
  })
  if (!response.ok()) {
    throw new Error(
      `Не удалось создать временного пользователя: register ${response.status()} ${await response.text()}`,
    )
  }
  return (await response.json()) as RegisteredUser
}

/** Best-effort cleanup for a run that fails before the UI delete step. */
async function deleteUserAsAdmin(
  request: APIRequestContext,
  userId: number,
): Promise<void> {
  const admin = await apiLogin(request, ADMIN_EMAIL)
  await request.delete(`/api/v1/users/${userId}`, {
    headers: { Authorization: `Bearer ${admin.access_token}` },
  })
}

/**
 * Admin panel scenario: an administrator signs in, finds a throwaway user by
 * email and exercises every moderation action offered by the users page:
 * block, unblock, grant admin, revoke admin and delete through the dialog.
 *
 * The admin account is provisioned outside the suite (see frontend/README.md):
 * the public registration endpoint cannot grant the admin flag.
 */
test('admin moderates a user from the admin panel', async ({ page, request }) => {
  const target = await registerThrowawayUser(request)

  try {
    await loginViaUi(page, ADMIN_EMAIL, 'customer')
    await page.goto('/admin/users')
    await expect(
      page.getByRole('heading', { name: 'Пользователи админ-панели' }),
    ).toBeVisible()

    await page.getByLabel('Поиск').fill(target.email)
    const row = page.getByRole('row').filter({ hasText: target.email })
    await expect(row).toBeVisible()

    await row.getByRole('button', { name: 'Заблокировать' }).click()
    await expect(
      page.getByRole('status').filter({ hasText: 'Пользователь заблокирован' }),
    ).toBeVisible()
    await expect(row.getByText('Заблокирован', { exact: true })).toBeVisible()

    await row.getByRole('button', { name: 'Разблокировать' }).click()
    await expect(
      page.getByRole('status').filter({ hasText: 'Пользователь разблокирован' }),
    ).toBeVisible()
    await expect(row.getByText('Активен', { exact: true })).toBeVisible()

    await row.getByRole('button', { name: 'Выдать права админа' }).click()
    await expect(
      page.getByRole('status').filter({
        hasText: 'Пользователю выданы права администратора',
      }),
    ).toBeVisible()
    await expect(row.getByText('Админ', { exact: true })).toBeVisible()

    await row.getByRole('button', { name: 'Снять права админа' }).click()
    await expect(
      page.getByRole('status').filter({
        hasText: 'Пользователю сняты права администратора',
      }),
    ).toBeVisible()
    await expect(row.getByText('Пользователь', { exact: true })).toBeVisible()

    await row.getByRole('button', { name: 'Удалить', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await expect(
      dialog.getByRole('heading', { name: 'Удалить пользователя' }),
    ).toBeVisible()
    await dialog.getByRole('button', { name: 'Удалить', exact: true }).click()

    await expect(
      page.getByRole('status').filter({ hasText: 'Пользователь удалён' }),
    ).toBeVisible()
    await expect(page.getByRole('row').filter({ hasText: target.email })).toHaveCount(0)
  } finally {
    await deleteUserAsAdmin(request, target.id).catch(() => undefined)
  }
})

test('non-admin sees access denied on the admin users page', async ({ page }) => {
  await loginViaUi(page, CUSTOMER_EMAIL, 'customer')
  await page.goto('/admin/users')

  await expect(
    page.getByRole('heading', { name: 'Пользователи админ-панели' }),
  ).toBeVisible()
  await expect(page.getByText(/Доступ запрещён/)).toBeVisible()
})
