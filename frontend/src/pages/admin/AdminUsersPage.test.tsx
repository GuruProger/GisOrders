import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'

import type { User } from '@/api/types'
import { useSession } from '@/features/auth/session'
import { server } from '@/test/msw'
import { TestProviders } from '@/test/providers'
import { AdminUsersPage } from './AdminUsersPage'

const admin: User = {
  id: 1,
  email: 'admin@example.com',
  username: 'admin',
  phone_number: null,
  is_admin: true,
  is_active: true,
}

const otherUser: User = {
  id: 42,
  email: 'ivan.petrov@example.com',
  username: 'ivan_petrov',
  phone_number: '+7 999 123-45-67',
  is_admin: false,
  is_active: true,
}

const blockedUser: User = {
  id: 77,
  email: 'blocked@example.com',
  username: 'blocked_user',
  phone_number: null,
  is_admin: false,
  is_active: false,
}

const anotherAdmin: User = {
  id: 88,
  email: 'moderator@example.com',
  username: 'moderator',
  phone_number: '+7 900 000-00-88',
  is_admin: true,
  is_active: true,
}

function renderPage() {
  return render(
    <TestProviders initialEntries={['/admin/users']}>
      <AdminUsersPage />
    </TestProviders>,
  )
}

function rowFor(text: string): HTMLElement {
  const row = screen.getByText(text).closest('tr')
  if (!row) throw new Error(`Row not found for ${text}`)
  return row as HTMLElement
}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))

beforeEach(() => {
  localStorage.clear()
  useSession.setState({ user: admin, status: 'authenticated' })
})

afterEach(() => {
  server.resetHandlers()
  useSession.getState().clear()
  localStorage.clear()
})

afterAll(() => server.close())

test('non-admin sees the forbidden state and no request is made', () => {
  let fetches = 0
  server.use(
    http.get('/api/v1/users/', () => {
      fetches += 1
      return HttpResponse.json({ users: [], total: 0 })
    }),
  )
  useSession.setState({ user: { ...admin, is_admin: false }, status: 'authenticated' })

  renderPage()

  expect(
    screen.getByRole('heading', { level: 1, name: 'Пользователи админ-панели' }),
  ).toBeInTheDocument()
  expect(screen.getByText(/Доступ запрещён/)).toBeInTheDocument()
  expect(fetches).toBe(0)
})

test('a restored session with a null profile shows a retry state, not access denied', () => {
  let fetches = 0
  server.use(
    http.get('/api/v1/users/', () => {
      fetches += 1
      return HttpResponse.json({ users: [], total: 0 })
    }),
  )
  useSession.setState({ user: null, status: 'authenticated' })

  renderPage()

  expect(
    screen.getByRole('heading', { level: 1, name: 'Пользователи админ-панели' }),
  ).toBeInTheDocument()
  expect(screen.getByText(/Не удалось загрузить профиль/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument()
  expect(screen.queryByText(/Доступ запрещён/)).not.toBeInTheDocument()
  expect(fetches).toBe(0)
})

test('loading session shows an h1 and a status message instead of access denied', () => {
  useSession.setState({ user: null, status: 'loading' })

  renderPage()

  expect(
    screen.getByRole('heading', { level: 1, name: 'Пользователи админ-панели' }),
  ).toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('Загрузка сессии…')
})

test('admin sees the rendered list and cannot act on their own row', async () => {
  server.use(
    http.get('/api/v1/users/', () =>
      HttpResponse.json({ users: [admin, otherUser], total: 2 }),
    ),
  )

  renderPage()

  expect(await screen.findByText('ivan_petrov')).toBeInTheDocument()

  const adminRow = rowFor('admin')
  expect(within(adminRow).getByText('1')).toBeInTheDocument()
  expect(within(adminRow).getByText('admin@example.com')).toBeInTheDocument()
  expect(within(adminRow).getByText('—')).toBeInTheDocument()
  expect(within(adminRow).getByText('Админ')).toBeInTheDocument()
  expect(within(adminRow).getByText('Активен')).toBeInTheDocument()
  expect(within(adminRow).getByRole('button', { name: 'Заблокировать' })).toBeDisabled()
  expect(within(adminRow).getByRole('button', { name: 'Снять права админа' })).toBeDisabled()
  expect(within(adminRow).getByRole('button', { name: 'Удалить' })).toBeDisabled()

  const otherRow = rowFor('ivan_petrov')
  expect(within(otherRow).getByText('42')).toBeInTheDocument()
  expect(within(otherRow).getByText('ivan.petrov@example.com')).toBeInTheDocument()
  expect(within(otherRow).getByText('+7 999 123-45-67')).toBeInTheDocument()
  expect(within(otherRow).getByText('Пользователь')).toBeInTheDocument()
  expect(within(otherRow).getByText('Активен')).toBeInTheDocument()
  expect(within(otherRow).getByRole('button', { name: 'Заблокировать' })).toBeEnabled()
  expect(within(otherRow).getByRole('button', { name: 'Выдать права админа' })).toBeEnabled()
  expect(within(otherRow).getByRole('button', { name: 'Удалить' })).toBeEnabled()
})

test('renders a wrapped { users, total } response', async () => {
  server.use(
    http.get('/api/v1/users/', () =>
      HttpResponse.json({ users: [otherUser], total: 1 }),
    ),
  )

  renderPage()

  expect(await screen.findByText('ivan_petrov')).toBeInTheDocument()
  expect(screen.getByText('Показано 1 из 1')).toBeInTheDocument()
})

test('renders a bare array response with X-Total-Count', async () => {
  server.use(
    http.get('/api/v1/users/', () =>
      HttpResponse.json([otherUser, blockedUser], {
        headers: { 'X-Total-Count': '2' },
      }),
    ),
  )

  renderPage()

  expect(await screen.findByText('ivan_petrov')).toBeInTheDocument()
  expect(screen.getByText('blocked_user')).toBeInTheDocument()
  expect(screen.getByText('Показано 2 из 2')).toBeInTheDocument()
})

test('search and status selects are sent as query parameters', async () => {
  const requests: URL[] = []
  server.use(
    http.get('/api/v1/users/', ({ request }) => {
      requests.push(new URL(request.url))
      return HttpResponse.json({ users: [], total: 0 })
    }),
  )

  renderPage()

  expect(await screen.findByText('Пользователей нет')).toBeInTheDocument()

  expect(requests[0]?.searchParams.get('page')).toBe('1')
  expect(requests[0]?.searchParams.get('per_page')).toBe('20')

  await userEvent.type(screen.getByLabelText('Поиск'), 'Иван')
  await vi.waitFor(() =>
    expect(requests.some((url) => url.searchParams.get('search') === 'Иван')).toBe(true),
  )

  await userEvent.selectOptions(screen.getByLabelText('Активные'), 'true')
  await vi.waitFor(() =>
    expect(requests.some((url) => url.searchParams.get('is_active') === 'true')).toBe(true),
  )

  await userEvent.selectOptions(screen.getByLabelText('Администраторы'), 'true')
  await vi.waitFor(() =>
    expect(requests.some((url) => url.searchParams.get('is_admin') === 'true')).toBe(true),
  )

  const combined = requests.find((url) => url.searchParams.get('is_admin') === 'true')
  expect(combined).toBeDefined()
  expect(combined?.searchParams.get('search')).toBe('Иван')
  expect(combined?.searchParams.get('is_active')).toBe('true')
  expect(combined?.searchParams.get('page')).toBe('1')
  expect(combined?.searchParams.get('per_page')).toBe('20')
})

test('pagination shows the total and requests the next page', async () => {
  const requests: URL[] = []
  server.use(
    http.get('/api/v1/users/', ({ request }) => {
      requests.push(new URL(request.url))
      return HttpResponse.json({ users: [otherUser], total: 25 })
    }),
  )

  renderPage()

  expect(await screen.findByText('Показано 1 из 25')).toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: 'Вперёд' }))

  await vi.waitFor(() =>
    expect(requests.some((url) => url.searchParams.get('page') === '2')).toBe(true),
  )
})

test('blocking and unblocking call the endpoints, toast and refresh', async () => {
  let getCalls = 0
  let blockCalls = 0
  let unblockCalls = 0
  server.use(
    http.get('/api/v1/users/', () => {
      getCalls += 1
      return HttpResponse.json({ users: [otherUser, blockedUser], total: 2 })
    }),
    http.post('/api/v1/users/42/block', () => {
      blockCalls += 1
      return HttpResponse.json({ ...otherUser, is_active: false })
    }),
    http.post('/api/v1/users/77/unblock', () => {
      unblockCalls += 1
      return HttpResponse.json({ ...blockedUser, is_active: true })
    }),
  )

  renderPage()

  await screen.findByText('ivan_petrov')
  const initialGets = getCalls

  await userEvent.click(
    within(rowFor('ivan_petrov')).getByRole('button', { name: 'Заблокировать' }),
  )

  expect(await screen.findByText('Пользователь заблокирован')).toBeInTheDocument()
  expect(blockCalls).toBe(1)
  await vi.waitFor(() => expect(getCalls).toBeGreaterThan(initialGets))

  const getsAfterBlock = getCalls

  await userEvent.click(
    within(rowFor('blocked_user')).getByRole('button', { name: 'Разблокировать' }),
  )

  expect(await screen.findByText('Пользователь разблокирован')).toBeInTheDocument()
  expect(unblockCalls).toBe(1)
  await vi.waitFor(() => expect(getCalls).toBeGreaterThan(getsAfterBlock))
})

test('granting and revoking admin sends PATCH and shows the toast', async () => {
  const patches: Array<{ id: string; body: unknown }> = []
  server.use(
    http.get('/api/v1/users/', () =>
      HttpResponse.json({ users: [otherUser, anotherAdmin], total: 2 }),
    ),
    http.patch('/api/v1/users/:id', async ({ request, params }) => {
      const body = (await request.json()) as { is_admin?: boolean }
      patches.push({ id: String(params.id), body })
      return HttpResponse.json({ ...otherUser, is_admin: body.is_admin ?? false })
    }),
  )

  renderPage()

  await screen.findByText('ivan_petrov')

  await userEvent.click(
    within(rowFor('ivan_petrov')).getByRole('button', { name: 'Выдать права админа' }),
  )

  expect(
    await screen.findByText('Пользователю выданы права администратора'),
  ).toBeInTheDocument()
  expect(patches).toEqual([{ id: '42', body: { is_admin: true } }])

  await userEvent.click(
    within(rowFor('moderator')).getByRole('button', { name: 'Снять права админа' }),
  )

  expect(
    await screen.findByText('Пользователю сняты права администратора'),
  ).toBeInTheDocument()
  expect(patches[1]).toEqual({ id: '88', body: { is_admin: false } })
})

test('deleting a user confirms, calls the endpoint and shows the toast', async () => {
  let deleteCalls = 0
  server.use(
    http.get('/api/v1/users/', () =>
      HttpResponse.json({ users: [otherUser], total: 1 }),
    ),
    http.delete('/api/v1/users/42', () => {
      deleteCalls += 1
      return new HttpResponse(null, { status: 204 })
    }),
  )

  renderPage()

  await screen.findByText('ivan_petrov')
  await userEvent.click(
    within(rowFor('ivan_petrov')).getByRole('button', { name: 'Удалить' }),
  )

  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByText(/ivan_petrov/)).toBeInTheDocument()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Удалить' }))

  expect(await screen.findByText('Пользователь удалён')).toBeInTheDocument()
  expect(deleteCalls).toBe(1)
})

test('a failed list request shows an error card and retry refetches', async () => {
  let fetches = 0
  server.use(
    http.get('/api/v1/users/', () => {
      fetches += 1
      if (fetches === 1) {
        return HttpResponse.json({ detail: 'Ошибка сервера' }, { status: 500 })
      }
      return HttpResponse.json({ users: [otherUser], total: 1 })
    }),
  )

  renderPage()

  expect(await screen.findByText('Не удалось загрузить пользователей.')).toBeInTheDocument()
  expect(
    screen.getByRole('heading', { level: 1, name: 'Пользователи админ-панели' }),
  ).toBeInTheDocument()
  expect(screen.getByRole('alert')).toHaveTextContent('Ошибка загрузки пользователей')

  await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))

  expect(await screen.findByText('ivan_petrov')).toBeInTheDocument()
  expect(fetches).toBe(2)
})
