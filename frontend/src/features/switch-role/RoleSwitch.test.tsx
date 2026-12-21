import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TestProviders } from '@/test/providers'
import { RoleSwitch } from './RoleSwitch'
import { useRoleMode } from './model'

function Harness() {
  const [mode] = useRoleMode()
  return (
    <div>
      <span data-testid="mode">{mode}</span>
      <RoleSwitch />
    </div>
  )
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

test('renders both options as a radiogroup with full labels', () => {
  render(<RoleSwitch />, { wrapper: TestProviders })

  expect(screen.getByRole('radiogroup', { name: 'Режим работы' })).toBeInTheDocument()
  expect(screen.getByRole('radio', { name: 'Заказчик' })).toBeChecked()
  expect(screen.getByRole('radio', { name: 'Исполнитель' })).not.toBeChecked()
  expect(screen.getByRole('radio', { name: 'Заказчик' })).toHaveTextContent('Заказчик')
})

test('arrow keys move the selection and persist the mode', async () => {
  render(
    <TestProviders>
      <Harness />
    </TestProviders>,
  )

  const customer = screen.getByRole('radio', { name: 'Заказчик' })
  customer.focus()
  await userEvent.keyboard('{ArrowRight}')

  expect(screen.getByRole('radio', { name: 'Исполнитель' })).toBeChecked()
  expect(screen.getByTestId('mode')).toHaveTextContent('executor')
  expect(localStorage.getItem('gisorders.mode')).toBe('executor')
})

test('labels never wrap and the control does not shrink inside the header', () => {
  render(<RoleSwitch />, { wrapper: TestProviders })

  expect(screen.getByRole('radiogroup')).toHaveClass('shrink-0')
  for (const radio of screen.getAllByRole('radio')) {
    expect(radio.querySelector('span')).toHaveClass('whitespace-nowrap')
  }
})
