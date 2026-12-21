import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { Link, Route, Routes } from 'react-router'
import type { User } from '@/api/types'
import { useSession } from '@/features/auth/session'
import { server } from '@/test/msw'
import { TestProviders } from '@/test/providers'
import { AppShell } from './AppShell'

const user: User = {
  id: 2,
  email: 'customer@example.com',
  username: 'customer',
  phone_number: null,
  is_admin: false,
  is_active: true,
}

const adminUser: User = { ...user, id: 1, username: 'admin', is_admin: true }

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))

afterEach(() => {
  cleanup()
  server.resetHandlers()
  useSession.getState().clear()
  localStorage.clear()
  document.title = ''
  document.documentElement.style.removeProperty('--shell-nav-rows')
})

afterAll(() => server.close())

function renderShell(options?: { initialEntries?: string[]; routes?: boolean }) {
  if (!options?.routes) {
    return render(<AppShell />, { wrapper: TestProviders })
  }

  return render(
    <TestProviders initialEntries={options.initialEntries ?? ['/']}>
      <Routes>
        <Route element={<AppShell />}>
          <Route path="/" element={<Link to="/map">Открыть карту</Link>} />
          <Route path="/map" element={<p>Карта заказов</p>} />
          <Route path="/admin" element={<p>Дашборд админки</p>} />
          <Route path="/admin/users" element={<p>Пользователи админки</p>} />
          <Route path="/admin/audit" element={<p>Журнал админки</p>} />
          <Route path="/nope" element={<p>Нет такой страницы</p>} />
        </Route>
      </Routes>
    </TestProviders>,
  )
}

test('role switch changes nav labels and persists mode', async () => {
  localStorage.clear()
  renderShell()
  expect(screen.getByRole('link', { name: 'Мои заказы' })).toBeInTheDocument()

  await userEvent.click(screen.getByRole('radio', { name: 'Исполнитель' }))

  expect(screen.getAllByRole('link', { name: 'Мои работы' }).length).toBeGreaterThan(0)
  expect(localStorage.getItem('gisorders.mode')).toBe('executor')
})

test('header and bottom nav are both present in DOM', () => {
  renderShell()
  expect(screen.getByRole('banner')).toBeInTheDocument()
  expect(screen.getByRole('navigation', { name: 'Основная навигация' })).toBeInTheDocument()
})

test('renders only one navigation variant and links to the profile', () => {
  renderShell()

  expect(screen.getAllByRole('navigation', { name: 'Основная навигация' })).toHaveLength(1)
  expect(screen.getByRole('link', { name: 'Открыть профиль' })).toHaveAttribute('href', '/profile')
  expect(screen.getByRole('link', { name: 'GisOrders — на главную' })).toHaveAttribute('href', '/')
})

test('exposes a skip link and focuses the main landmark on route change', async () => {
  const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})

  renderShell({ initialEntries: ['/'], routes: true })

  const skipLink = screen.getByRole('link', { name: 'Перейти к содержимому' })
  expect(skipLink).toHaveAttribute('href', '#main')

  const main = screen.getByRole('main')
  expect(main).toHaveAttribute('id', 'main')
  expect(main).toHaveAttribute('tabindex', '-1')

  await userEvent.click(screen.getByRole('link', { name: 'Открыть карту' }))
  expect(await screen.findByText('Карта заказов')).toBeInTheDocument()

  await waitFor(() => expect(document.activeElement).toBe(main))
  expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 0 }))
  scrollTo.mockRestore()
})

test('sets document.title for shell routes that do not manage their own', async () => {
  renderShell({ initialEntries: ['/map'], routes: true })
  expect(await screen.findByText('Карта заказов')).toBeInTheDocument()
  expect(document.title).toBe('Карта — GisOrders')
})

test('sets the not-found title for an unknown path', async () => {
  renderShell({ initialEntries: ['/nope'], routes: true })
  expect(await screen.findByText('Нет такой страницы')).toBeInTheDocument()
  expect(document.title).toBe('Страница не найдена — GisOrders')
})

test('admin route gets an admin dashboard title', async () => {
  useSession.setState({ user: adminUser, status: 'authenticated' })
  renderShell({ initialEntries: ['/admin'], routes: true })
  expect(await screen.findByText('Дашборд админки')).toBeInTheDocument()
  expect(document.title).toBe('Дашборд — GisOrders')
})

test('shows the unread count badge on the chats navigation item', async () => {
  useSession.setState({ user, status: 'authenticated' })
  server.use(http.get('/api/v1/chats/unread/count', () => HttpResponse.json({ unread_count: 3 })))

  renderShell()

  expect(await screen.findByLabelText('3 непрочитанных')).toBeInTheDocument()
})

test('admin user sees admin navigation links including the audit log', () => {
  useSession.setState({ user: adminUser, status: 'authenticated' })

  renderShell()

  expect(screen.getByRole('link', { name: 'Пользователи' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Заказы' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Журнал' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Дашборд' })).toBeInTheDocument()
})

test('non-admin user does not see admin navigation links', () => {
  useSession.setState({ user, status: 'authenticated' })

  renderShell()

  expect(screen.queryByRole('link', { name: 'Пользователи' })).not.toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'Заказы' })).not.toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'Журнал' })).not.toBeInTheDocument()
})

test('nested admin route highlights only the users tab, not the dashboard', async () => {
  useSession.setState({ user: adminUser, status: 'authenticated' })

  renderShell({ initialEntries: ['/admin/users'], routes: true })
  expect(await screen.findByText('Пользователи админки')).toBeInTheDocument()

  expect(screen.getByRole('link', { name: 'Пользователи' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  expect(screen.getByRole('link', { name: 'Дашборд' })).not.toHaveAttribute('aria-current')
})

test('the active bottom tab is marked with more than colour', () => {
  useSession.setState({ user, status: 'authenticated' })

  renderShell()

  const feed = screen.getByRole('link', { name: 'Лента' })
  expect(feed).toHaveAttribute('aria-current', 'page')
  expect(feed).toHaveClass('border-moss-600', 'font-semibold')
})

test('admin mobile bottom nav groups admin links in a separate row and main reserves two rows', () => {
  useSession.setState({ user: adminUser, status: 'authenticated' })

  renderShell()

  const nav = screen.getByRole('navigation', { name: 'Основная навигация' })
  const adminList = within(nav).getByRole('list', { name: 'Администрирование' })
  const primaryList = within(nav).getByRole('list', { name: 'Основные разделы' })

  expect(adminList).toHaveClass('grid-cols-4')
  expect(within(adminList).getAllByRole('listitem')).toHaveLength(4)
  expect(primaryList).toHaveClass('grid-cols-5')
  expect(within(primaryList).getAllByRole('listitem')).toHaveLength(5)

  expect(screen.getByRole('main')).toHaveClass(
    'pb-[calc(8rem+env(safe-area-inset-bottom))]',
  )
  expect(document.documentElement.style.getPropertyValue('--shell-nav-rows')).toBe('2')
})

test('non-admin mobile bottom nav uses one five-column row and main reserves one row', () => {
  useSession.setState({ user, status: 'authenticated' })

  renderShell()

  const nav = screen.getByRole('navigation', { name: 'Основная навигация' })
  expect(within(nav).queryByRole('list', { name: 'Администрирование' })).not.toBeInTheDocument()
  const primaryList = within(nav).getByRole('list', { name: 'Основные разделы' })
  expect(primaryList).toHaveClass('grid-cols-5')
  expect(within(primaryList).getAllByRole('listitem')).toHaveLength(5)

  expect(screen.getByRole('main')).toHaveClass(
    'pb-[calc(4rem+env(safe-area-inset-bottom))]',
  )
  expect(document.documentElement.style.getPropertyValue('--shell-nav-rows')).toBe('1')
})
