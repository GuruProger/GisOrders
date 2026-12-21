import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'

import type { Order, User } from '@/api/types'
import { useSession } from '@/features/auth/session'
import { server } from '@/test/msw'
import { TestProviders } from '@/test/providers'
import { AdminOrdersPage } from './AdminOrdersPage'

const admin: User = {
  id: 1,
  email: 'admin@example.com',
  username: 'admin',
  phone_number: null,
  is_admin: true,
  is_active: true,
}

const baseOrder: Order = {
  id: 1,
  title: 'Открытый заказ',
  description: 'Дерево во дворе',
  min_price: 2000,
  max_price: 3500,
  deadline: '2027-12-01T10:00:00Z',
  address: 'Москва, ул. Лесная, 1',
  tree_type: 'сосна',
  tree_height: 12,
  tree_diameter: 35,
  photos: null,
  status: 'open',
  created_at: '2026-10-01T10:00:00Z',
  closed_at: null,
  executor_confirmed_at: null,
  cancellation_reason: null,
  customer_id: 5,
  accepted_proposal_id: null,
  lat: 55.751,
  lon: 37.618,
  proposals_count: 3,
}

const openOrder: Order = baseOrder
const assignedOrder: Order = {
  ...baseOrder,
  id: 2,
  title: 'Заказ в работе',
  status: 'assigned',
  accepted_proposal_id: 11,
  customer_id: 6,
  proposals_count: 1,
  created_at: '2026-10-02T10:00:00Z',
}
const closedOrder: Order = {
  ...baseOrder,
  id: 3,
  title: 'Закрытый заказ',
  status: 'closed',
  closed_at: '2026-10-20T10:00:00Z',
  customer_id: 7,
  proposals_count: 0,
  created_at: '2026-10-03T10:00:00Z',
}

function renderPage() {
  return render(
    <TestProviders initialEntries={['/admin/orders']}>
      <AdminOrdersPage />
    </TestProviders>,
  )
}

function rowFor(title: string): HTMLElement {
  const row = screen.getByText(title).closest('tr')
  if (!row) throw new Error(`Row not found for ${title}`)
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

test('admin sees orders with client and proposal columns, without an executor column', async () => {
  server.use(
    http.get('/api/v1/orders/admin', () =>
      HttpResponse.json({ orders: [openOrder, assignedOrder, closedOrder], total: 3 }),
    ),
  )

  renderPage()

  expect(await screen.findByText('Открытый заказ')).toBeInTheDocument()
  expect(screen.getByText('Клиент')).toBeInTheDocument()
  expect(screen.getByText('Отклики')).toBeInTheDocument()
  // accepted_proposal_id must not be presented as an executor.
  expect(screen.queryByText('Исполнитель')).not.toBeInTheDocument()

  const openRow = rowFor('Открытый заказ')
  expect(within(openRow).getByText('5')).toBeInTheDocument()
  expect(within(openRow).getByText('3')).toBeInTheDocument()
  expect(within(openRow).getByText('Открыт')).toBeInTheDocument()
  expect(within(openRow).getByRole('link', { name: 'Редактировать' })).toHaveAttribute(
    'href',
    '/orders/1/edit',
  )

  // Admins may moderate (edit) any order, not only open ones.
  const assignedRow = rowFor('Заказ в работе')
  expect(within(assignedRow).getByText('В работе')).toBeInTheDocument()
  expect(within(assignedRow).getByRole('link', { name: 'Редактировать' })).toHaveAttribute(
    'href',
    '/orders/2/edit',
  )

  const closedRow = rowFor('Закрытый заказ')
  expect(within(closedRow).getByText('Закрыт')).toBeInTheDocument()
})

test('non-admin sees the forbidden state and no request is made', () => {
  let fetches = 0
  server.use(
    http.get('/api/v1/orders/admin', () => {
      fetches += 1
      return HttpResponse.json({ orders: [], total: 0 })
    }),
  )
  useSession.setState({ user: { ...admin, is_admin: false }, status: 'authenticated' })

  renderPage()

  expect(screen.getByRole('heading', { level: 1, name: 'Заказы админ-панели' })).toBeInTheDocument()
  expect(screen.getByText(/Доступ запрещён/)).toBeInTheDocument()
  expect(fetches).toBe(0)
})

test('loading session shows an h1 and a status message instead of access denied', () => {
  useSession.setState({ user: null, status: 'loading' })

  renderPage()

  expect(screen.getByRole('heading', { level: 1, name: 'Заказы админ-панели' })).toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('Загрузка сессии…')
  expect(screen.queryByText(/Доступ запрещён/)).not.toBeInTheDocument()
})

test('a restored session with a null profile shows a retry state, not access denied', () => {
  let fetches = 0
  server.use(
    http.get('/api/v1/orders/admin', () => {
      fetches += 1
      return HttpResponse.json({ orders: [], total: 0 })
    }),
  )
  useSession.setState({ user: null, status: 'authenticated' })

  renderPage()

  expect(screen.getByRole('heading', { level: 1, name: 'Заказы админ-панели' })).toBeInTheDocument()
  expect(screen.getByText(/Не удалось загрузить профиль/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument()
  expect(screen.queryByText(/Доступ запрещён/)).not.toBeInTheDocument()
  expect(fetches).toBe(0)
})

test('a failed list request keeps the h1 and offers a retry', async () => {
  let fetches = 0
  server.use(
    http.get('/api/v1/orders/admin', () => {
      fetches += 1
      if (fetches === 1) {
        return HttpResponse.json({ detail: 'Ошибка сервера' }, { status: 500 })
      }
      return HttpResponse.json({ orders: [openOrder], total: 1 })
    }),
  )

  renderPage()

  expect(await screen.findByText('Не удалось загрузить заказы.')).toBeInTheDocument()
  expect(screen.getByRole('heading', { level: 1, name: 'Заказы админ-панели' })).toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))

  expect(await screen.findByText('Открытый заказ')).toBeInTheDocument()
  expect(fetches).toBe(2)
})

test('status and search filters are sent to the admin orders endpoint', async () => {
  const requests: URL[] = []
  server.use(
    http.get('/api/v1/orders/admin', ({ request }) => {
      requests.push(new URL(request.url))
      return HttpResponse.json({ orders: [], total: 0 })
    }),
  )

  renderPage()

  expect(await screen.findByText('Заказов нет')).toBeInTheDocument()

  await userEvent.selectOptions(screen.getByLabelText('Статус'), 'open')
  await vi.waitFor(() =>
    expect(requests.some((url) => url.searchParams.get('status') === 'open')).toBe(true),
  )

  await userEvent.type(screen.getByLabelText('Поиск'), 'сосна')
  await vi.waitFor(() =>
    expect(requests.some((url) => url.searchParams.get('search') === 'сосна')).toBe(true),
  )
})

test('pagination shows the total and requests the next page', async () => {
  const requests: URL[] = []
  server.use(
    http.get('/api/v1/orders/admin', ({ request }) => {
      requests.push(new URL(request.url))
      return HttpResponse.json(
        { orders: [openOrder], total: 25 },
        { headers: { 'X-Total-Count': '25' } },
      )
    }),
  )

  renderPage()

  expect(await screen.findByText('Показано 1 из 25')).toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: 'Вперёд' }))

  await vi.waitFor(() =>
    expect(requests.some((url) => url.searchParams.get('page') === '2')).toBe(true),
  )
})

test('closing an order confirms, sends the optional reason and refreshes', async () => {
  let posted: Record<string, unknown> | undefined
  server.use(
    http.get('/api/v1/orders/admin', () =>
      HttpResponse.json({ orders: [openOrder], total: 1 }),
    ),
    http.post('/api/v1/orders/1/close', async ({ request }) => {
      posted = (await request.json()) as Record<string, unknown>
      return HttpResponse.json({
        ...openOrder,
        status: 'closed',
        closed_at: '2026-11-01T10:00:00Z',
      })
    }),
  )

  renderPage()

  await screen.findByText('Открытый заказ')
  await userEvent.click(within(rowFor('Открытый заказ')).getByRole('button', { name: 'Закрыть' }))

  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByText(/будет закрыт/)).toBeInTheDocument()
  await userEvent.type(within(dialog).getByLabelText('Причина закрытия'), 'Сучья')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Закрыть заказ' }))

  expect(posted).toEqual({ cancellation_reason: 'Сучья' })
  expect(await screen.findByText('Заказ закрыт')).toBeInTheDocument()
})

test('deleting an order confirms and calls the delete endpoint', async () => {
  let deleted = 0
  server.use(
    http.get('/api/v1/orders/admin', () =>
      HttpResponse.json({ orders: [openOrder], total: 1 }),
    ),
    http.delete('/api/v1/orders/1', () => {
      deleted += 1
      return new HttpResponse(null, { status: 204 })
    }),
  )

  renderPage()

  await screen.findByText('Открытый заказ')
  await userEvent.click(within(rowFor('Открытый заказ')).getByRole('button', { name: 'Удалить' }))

  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByText(/без возможности восстановления/)).toBeInTheDocument()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Удалить' }))

  expect(deleted).toBe(1)
  expect(await screen.findByText('Заказ удалён')).toBeInTheDocument()
})
