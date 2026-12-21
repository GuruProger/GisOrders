import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { setRoleMode } from '@/features/switch-role/model'
import { useSession } from '@/features/auth/session'
import { TestProviders } from '@/test/providers'
import { Header } from './Header'

function renderHeader(initialEntries: string[] = ['/']) {
  return render(
    <TestProviders initialEntries={initialEntries}>
      <Header />
      <Routes>
        <Route path="/orders/new" element={<p>Форма нового заказа</p>} />
        <Route path="/admin/users" element={<p>Пользователи админки</p>} />
      </Routes>
    </TestProviders>,
  )
}

beforeEach(() => {
  localStorage.clear()
  setRoleMode('customer')
})

afterEach(() => {
  cleanup()
  useSession.getState().clear()
  localStorage.clear()
})

test('customer mode shows the create-order link and it navigates to the form', async () => {
  renderHeader()

  const createLink = screen.getByRole('link', { name: 'Создать заказ' })
  expect(createLink).toHaveAttribute('href', '/orders/new')

  await userEvent.click(createLink)

  expect(await screen.findByText('Форма нового заказа')).toBeInTheDocument()
})

test('executor mode does not show the create-order link', () => {
  setRoleMode('executor')

  renderHeader()

  expect(screen.queryByRole('link', { name: 'Создать заказ' })).not.toBeInTheDocument()
})

test('header clips horizontal overflow and keeps the actions from shrinking', () => {
  renderHeader()

  expect(screen.getByRole('banner')).toHaveClass('overflow-x-clip')
  const actions = screen.getByRole('link', { name: 'Открыть профиль' }).parentElement
  expect(actions).toHaveClass('ml-auto', 'min-w-0', 'shrink-0')
  expect(screen.getByRole('link', { name: 'Создать заказ' })).toHaveClass('shrink-0')
})

test('create-order label is hidden below 480px so RoleSwitch and avatar fit at 400–430px', () => {
  renderHeader()

  const label = screen.getByText('Создать заказ')
  expect(label).toHaveClass('max-[479px]:hidden')
  const createLink = screen.getByRole('link', { name: 'Создать заказ' })
  expect(createLink).toHaveClass('max-[479px]:w-11')
  expect(screen.getByRole('radiogroup', { name: 'Режим работы' })).toHaveClass('shrink-0')
})

test('admin area replaces the noisy role switch with an administrator badge', () => {
  renderHeader(['/admin/users'])

  expect(screen.queryByRole('radiogroup', { name: 'Режим работы' })).not.toBeInTheDocument()
  expect(screen.getByText('Администратор')).toBeInTheDocument()
})

test('role switch stays visible outside the admin area', () => {
  renderHeader(['/'])

  expect(screen.getByRole('radiogroup', { name: 'Режим работы' })).toBeInTheDocument()
  expect(screen.queryByText('Администратор')).not.toBeInTheDocument()
})
