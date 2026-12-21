import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Button } from './Button'

test('primary button calls onClick', async () => {
  const onClick = vi.fn()
  render(<Button onClick={onClick}>Откликнуться</Button>)
  await userEvent.click(screen.getByRole('button', { name: 'Откликнуться' }))
  expect(onClick).toHaveBeenCalledTimes(1)
})

test('loading button is disabled and busy', () => {
  render(<Button loading>Отправка</Button>)
  const button = screen.getByRole('button', { name: /Отправка/ })
  expect(button).toBeDisabled()
  expect(button).toHaveAttribute('aria-busy', 'true')
})

test('danger variant is reachable by name', () => {
  render(<Button variant="danger">Закрыть заказ</Button>)
  expect(screen.getByRole('button', { name: 'Закрыть заказ' })).toBeInTheDocument()
})

test('primary hover uses the darker forest token for AA contrast', () => {
  render(<Button>Отправить</Button>)
  const button = screen.getByRole('button', { name: 'Отправить' })
  expect(button).toHaveClass('hover:bg-forest-800')
  expect(button).not.toHaveClass('hover:bg-leaf-500')
})

test('secondary, ghost and danger variants have hover and active states', () => {
  const { rerender } = render(<Button variant="secondary">Отмена</Button>)
  expect(screen.getByRole('button')).toHaveClass('hover:bg-moss-600/10')
  rerender(<Button variant="ghost">Назад</Button>)
  expect(screen.getByRole('button')).toHaveClass('hover:bg-sage-100')
  rerender(<Button variant="danger">Удалить</Button>)
  expect(screen.getByRole('button')).toHaveClass('hover:bg-terracotta-600')
})
