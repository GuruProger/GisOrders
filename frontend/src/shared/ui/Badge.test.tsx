import { render, screen } from '@testing-library/react'
import { Badge } from './Badge'

test('maps backend statuses to Russian labels', () => {
  const cases = [
    ['open', 'Открыт'],
    ['assigned', 'В работе'],
    ['completed', 'Завершён'],
    ['closed', 'Закрыт'],
    ['accepted', 'Принят'],
    ['pending', 'Ожидает'],
    ['rejected', 'Отклонён'],
  ] as const

  for (const [status, label] of cases) {
    const { unmount } = render(<Badge status={status} />)
    expect(screen.getByText(label)).toBeInTheDocument()
    unmount()
  }
})

test('visually distinguishes work from pending and completed from accepted', () => {
  const classFor = (variant: 'work' | 'pending' | 'completed' | 'accepted'): string => {
    const { container, unmount } = render(<Badge variant={variant} />)
    const className = container.firstElementChild?.getAttribute('class') ?? ''
    unmount()
    return className
  }

  expect(classFor('work')).not.toBe(classFor('pending'))
  expect(classFor('completed')).not.toBe(classFor('accepted'))
})
