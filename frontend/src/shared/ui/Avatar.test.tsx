import { render, screen } from '@testing-library/react'
import { Avatar } from './Avatar'

test('shows initials for a full name', () => {
  render(<Avatar name="Анна Петрова" />)
  expect(screen.getByText('АП')).toBeInTheDocument()
})

test('falls back to a neutral placeholder for an empty name', () => {
  render(<Avatar name="   " />)
  expect(screen.getByText('?')).toBeInTheDocument()
})

test('is decorative by default and exposes a name when it is the only identity cue', () => {
  const { container, unmount } = render(<Avatar name="Анна Петрова" />)
  expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true')
  unmount()

  render(<Avatar name="Анна Петрова" decorative={false} />)
  expect(screen.getByRole('img', { name: 'Анна Петрова' })).not.toHaveAttribute('aria-hidden')
})
