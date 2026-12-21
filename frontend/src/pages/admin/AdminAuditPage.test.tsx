import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'

import type { AdminAuditEntry, User } from '@/api/types'
import { useSession } from '@/features/auth/session'
import { server } from '@/test/msw'
import { TestProviders } from '@/test/providers'
import { AdminAuditPage } from './AdminAuditPage'

const admin: User = {
  id: 1,
  email: 'admin@example.com',
  username: 'admin',
  phone_number: null,
  is_admin: true,
  is_active: true,
}

const entry: AdminAuditEntry = {
  id: 1,
  actor_id: 1,
  actor_username: 'admin',
  action: 'user.block',
  target_type: 'user',
  target_id: 42,
  target_label: 'ivan_petrov',
  changes: { is_active: { from: true, to: false } },
  request_id: 'req-1',
  created_at: '2026-12-08T10:00:00Z',
}

const cliEntry: AdminAuditEntry = {
  id: 2,
  actor_id: null,
  actor_username: 'cli',
  action: 'cli.grant_admin',
  target_type: 'user',
  target_id: 77,
  target_label: 'new_admin',
  changes: { is_admin: { from: false, to: true } },
  request_id: null,
  created_at: '2026-12-08T09:00:00Z',
}

function renderPage() {
  return render(
    <TestProviders initialEntries={['/admin/audit']}>
      <AdminAuditPage />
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

test('non-admin sees the forbidden state and no request is made', () => {
  let fetches = 0
  server.use(
    http.get('/api/v1/admin/audit', () => {
      fetches += 1
      return HttpResponse.json({ entries: [], total: 0 })
    }),
  )
  useSession.setState({ user: { ...admin, is_admin: false }, status: 'authenticated' })

  renderPage()

  expect(screen.getByRole('heading', { level: 1, name: 'Журнал действий' })).toBeInTheDocument()
  expect(screen.getByText(/Доступ запрещён/)).toBeInTheDocument()
  expect(fetches).toBe(0)
})

test('a restored session with a null profile shows a retry state, not access denied', () => {
  let fetches = 0
  server.use(
    http.get('/api/v1/admin/audit', () => {
      fetches += 1
      return HttpResponse.json({ entries: [], total: 0 })
    }),
  )
  useSession.setState({ user: null, status: 'authenticated' })

  renderPage()

  expect(screen.getByRole('heading', { level: 1, name: 'Журнал действий' })).toBeInTheDocument()
  expect(screen.getByText(/Не удалось загрузить профиль/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument()
  expect(screen.queryByText(/Доступ запрещён/)).not.toBeInTheDocument()
  expect(fetches).toBe(0)
})

test('loading session shows an h1 and a status message instead of access denied', () => {
  useSession.setState({ user: null, status: 'loading' })

  renderPage()

  expect(screen.getByRole('heading', { level: 1, name: 'Журнал действий' })).toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('Загрузка сессии…')
})

test('renders entries, including a null-actor CLI row', async () => {
  server.use(
    http.get('/api/v1/admin/audit', () =>
      HttpResponse.json({ entries: [entry, cliEntry], total: 2 }),
    ),
  )

  renderPage()

  expect(await screen.findByText('user.block')).toBeInTheDocument()
  expect(screen.getByText('ivan_petrov')).toBeInTheDocument()
  expect(screen.getByText('Пользователь #42')).toBeInTheDocument()
  expect(screen.getByText('is_active: true → false')).toBeInTheDocument()
  expect(screen.getByText('cli.grant_admin')).toBeInTheDocument()
  expect(screen.getByText('CLI')).toBeInTheDocument()
  expect(screen.getByText('Показано 2 из 2')).toBeInTheDocument()
})

test('filters and pagination are sent as query parameters', async () => {
  const requests: URL[] = []
  server.use(
    http.get('/api/v1/admin/audit', ({ request }) => {
      requests.push(new URL(request.url))
      return HttpResponse.json({ entries: [entry], total: 25 })
    }),
  )

  renderPage()

  expect(await screen.findByText('user.block')).toBeInTheDocument()
  expect(requests[0]?.searchParams.get('page')).toBe('1')
  expect(requests[0]?.searchParams.get('per_page')).toBe('20')

  await userEvent.type(screen.getByLabelText('Действие'), 'user.block')
  await vi.waitFor(() =>
    expect(requests.some((url) => url.searchParams.get('action') === 'user.block')).toBe(true),
  )

  await userEvent.selectOptions(screen.getByLabelText('Тип объекта'), 'order')
  await vi.waitFor(() =>
    expect(requests.some((url) => url.searchParams.get('target_type') === 'order')).toBe(true),
  )

  await userEvent.type(screen.getByLabelText('ID администратора'), '5')
  await vi.waitFor(() =>
    expect(requests.some((url) => url.searchParams.get('actor_id') === '5')).toBe(true),
  )

  fireEvent.change(screen.getByLabelText('С даты'), { target: { value: '2026-12-01' } })
  fireEvent.change(screen.getByLabelText('По дату'), { target: { value: '2026-12-08' } })
  await vi.waitFor(() =>
    expect(
      requests.some(
        (url) =>
          url.searchParams.get('date_from') === '2026-12-01T00:00:00Z' &&
          url.searchParams.get('date_to') === '2026-12-08T23:59:59Z',
      ),
    ).toBe(true),
  )

  await userEvent.selectOptions(screen.getByLabelText('Порядок'), 'asc')
  await vi.waitFor(() =>
    expect(requests.some((url) => url.searchParams.get('sort_order') === 'asc')).toBe(true),
  )

  const combined = requests.find(
    (url) =>
      url.searchParams.get('action') === 'user.block' &&
      url.searchParams.get('target_type') === 'order' &&
      url.searchParams.get('actor_id') === '5',
  )
  expect(combined).toBeDefined()
  expect(combined?.searchParams.get('page')).toBe('1')

  await userEvent.click(screen.getByRole('button', { name: 'Вперёд' }))
  await vi.waitFor(() =>
    expect(
      requests.some(
        (url) => url.searchParams.get('page') === '2' && url.searchParams.get('action') === 'user.block',
      ),
    ).toBe(true),
  )
})

test('a failed list request shows an error card and retry refetches', async () => {
  let fetches = 0
  server.use(
    http.get('/api/v1/admin/audit', () => {
      fetches += 1
      if (fetches === 1) {
        return HttpResponse.json({ detail: 'Ошибка сервера' }, { status: 500 })
      }
      return HttpResponse.json({ entries: [entry], total: 1 })
    }),
  )

  renderPage()

  expect(await screen.findByText('Не удалось загрузить журнал действий.')).toBeInTheDocument()
  expect(screen.getByRole('heading', { level: 1, name: 'Журнал действий' })).toBeInTheDocument()
  expect(screen.getByRole('alert')).toHaveTextContent('Ошибка загрузки журнала действий')

  await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))

  expect(await screen.findByText('user.block')).toBeInTheDocument()
  expect(fetches).toBe(2)
})
