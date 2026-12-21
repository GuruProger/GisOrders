import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'

import type { AdminStats, User } from '@/api/types'
import { useSession } from '@/features/auth/session'
import { server } from '@/test/msw'
import { TestProviders } from '@/test/providers'
import { AdminDashboardPage } from './AdminDashboardPage'

const admin: User = {
  id: 1,
  email: 'admin@example.com',
  username: 'admin',
  phone_number: null,
  is_admin: true,
  is_active: true,
}

const stats: AdminStats = {
  users: { total: 101, active: 80, blocked: 21, admins: 3 },
  orders: { total: 202, open: 150, assigned: 30, completed: 15, closed: 7 },
  orders_daily: [
    { date: '2026-11-25', created: 1 },
    { date: '2026-11-26', created: 2 },
    { date: '2026-11-27', created: 0 },
    { date: '2026-11-28', created: 3 },
    { date: '2026-11-29', created: 4 },
    { date: '2026-11-30', created: 0 },
    { date: '2026-12-01', created: 0 },
    { date: '2026-12-02', created: 2 },
    { date: '2026-12-03', created: 5 },
    { date: '2026-12-04', created: 1 },
    { date: '2026-12-05', created: 0 },
    { date: '2026-12-06', created: 3 },
    { date: '2026-12-07', created: 11 },
    { date: '2026-12-08', created: 5 },
  ],
  proposals: { total: 303, pending: 120, accepted: 90, rejected: 93 },
  chats: { total: 404, active: 350, inactive: 54 },
  messages: { total: 505, unread: 77 },
}

function renderPage() {
  return render(
    <TestProviders initialEntries={['/admin']}>
      <AdminDashboardPage />
    </TestProviders>,
  )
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

test('admin sees aggregate counters for every section', async () => {
  server.use(http.get('/api/v1/admin/stats', () => HttpResponse.json(stats)))

  renderPage()

  // The loading state also renders the h1, so wait for the loaded sections.
  expect(await screen.findByRole('heading', { name: 'Пользователи' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { level: 1, name: 'Дашборд' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Заказы' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Отклики' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Чаты' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Сообщения' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Динамика заказов' })).toBeInTheDocument()

  // Every fixture value is unique, so a single text match is enough.
  for (const value of [101, 80, 21, 3, 202, 150, 30, 15, 7, 303, 120, 90, 93, 404, 350, 54, 505, 77]) {
    expect(screen.getByText(String(value))).toBeInTheDocument()
  }
})

test('renders the daily order bars with labels and total', async () => {
  server.use(http.get('/api/v1/admin/stats', () => HttpResponse.json(stats)))

  renderPage()

  expect(await screen.findByRole('heading', { name: 'Динамика заказов' })).toBeInTheDocument()

  const list = screen.getByRole('list', {
    name: 'Создано заказов по дням за последние 14 дней',
  })
  expect(within(list).getAllByRole('listitem')).toHaveLength(14)
  expect(within(list).getByText('8 дек: 5')).toBeInTheDocument()
  expect(within(list).getByText('1 дек: 0')).toBeInTheDocument()

  // 37 is the fixture sum and appears in no other counter.
  expect(screen.getByText('37')).toBeInTheDocument()
})

test('non-admin sees the forbidden state and no request is made', () => {
  let fetches = 0
  server.use(
    http.get('/api/v1/admin/stats', () => {
      fetches += 1
      return HttpResponse.json(stats)
    }),
  )
  useSession.setState({ user: { ...admin, is_admin: false }, status: 'authenticated' })

  renderPage()

  expect(screen.getByRole('heading', { level: 1, name: 'Дашборд' })).toBeInTheDocument()
  expect(screen.getByText(/Доступ запрещён/)).toBeInTheDocument()
  expect(fetches).toBe(0)
})

test('a restored session with a null profile shows a retry state, not access denied', () => {
  let fetches = 0
  server.use(
    http.get('/api/v1/admin/stats', () => {
      fetches += 1
      return HttpResponse.json(stats)
    }),
  )
  useSession.setState({ user: null, status: 'authenticated' })

  renderPage()

  expect(screen.getByRole('heading', { level: 1, name: 'Дашборд' })).toBeInTheDocument()
  expect(screen.getByText(/Не удалось загрузить профиль/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument()
  expect(screen.queryByText(/Доступ запрещён/)).not.toBeInTheDocument()
  expect(fetches).toBe(0)
})

test('zero-order days keep a visible baseline bar and the chart shows a peak caption', async () => {
  server.use(http.get('/api/v1/admin/stats', () => HttpResponse.json(stats)))

  renderPage()

  const list = await screen.findByRole('list', {
    name: 'Создано заказов по дням за последние 14 дней',
  })
  const zeroItem = within(list).getByText('1 дек: 0').closest('li')
  expect(zeroItem).not.toBeNull()
  const baseline = zeroItem?.querySelector('[aria-hidden="true"]')
  expect(baseline).toHaveClass('bg-line')
  expect(baseline).toHaveStyle({ height: '2px' })

  const peakItem = within(list).getByText('7 дек: 11').closest('li')
  expect(peakItem?.querySelector('[aria-hidden="true"]')).toHaveClass('bg-leaf-500')

  expect(screen.getByText(/Максимум за день/)).toBeInTheDocument()
})

test('failed stats request shows a retry that reloads the counters', async () => {
  let fetches = 0
  server.use(
    http.get('/api/v1/admin/stats', () => {
      fetches += 1
      if (fetches === 1) {
        return HttpResponse.json({ detail: 'Ошибка сервера' }, { status: 500 })
      }
      return HttpResponse.json(stats)
    }),
  )

  renderPage()

  expect(await screen.findByText('Не удалось загрузить статистику.')).toBeInTheDocument()
  expect(screen.getByRole('heading', { level: 1, name: 'Дашборд' })).toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))

  expect(await screen.findByText('101')).toBeInTheDocument()
  expect(fetches).toBe(2)
})
