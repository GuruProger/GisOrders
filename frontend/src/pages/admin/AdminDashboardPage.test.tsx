import { render, screen } from '@testing-library/react'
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

  expect(await screen.findByRole('heading', { name: 'Дашборд' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Пользователи' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Заказы' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Отклики' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Чаты' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Сообщения' })).toBeInTheDocument()

  // Every fixture value is unique, so a single text match is enough.
  for (const value of [101, 80, 21, 3, 202, 150, 30, 15, 7, 303, 120, 90, 93, 404, 350, 54, 505, 77]) {
    expect(screen.getByText(String(value))).toBeInTheDocument()
  }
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

  expect(screen.getByText(/Доступ запрещён/)).toBeInTheDocument()
  expect(fetches).toBe(0)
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

  await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))

  expect(await screen.findByText('101')).toBeInTheDocument()
  expect(fetches).toBe(2)
})
