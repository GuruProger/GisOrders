import { act, fireEvent, render, screen } from '@testing-library/react'
import { ToastProvider, useToast } from './providers'

function Harness({ onAction }: { onAction: () => void }) {
  const toast = useToast()
  return (
    <button
      type="button"
      onClick={() =>
        toast.show('Отклик отправлен', {
          durationMs: 8_000,
          action: { label: 'Перейти в чат', onClick: onAction },
        })
      }
    >
      show
    </button>
  )
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

test('keeps an action toast visible for the requested duration', () => {
  render(
    <ToastProvider>
      <Harness onAction={vi.fn()} />
    </ToastProvider>,
  )

  fireEvent.click(screen.getByRole('button', { name: 'show' }))
  expect(screen.getByText('Отклик отправлен')).toBeInTheDocument()

  act(() => {
    vi.advanceTimersByTime(7_999)
  })
  expect(screen.getByText('Отклик отправлен')).toBeInTheDocument()

  act(() => {
    vi.advanceTimersByTime(1)
  })
  expect(screen.queryByText('Отклик отправлен')).not.toBeInTheDocument()
})

test('runs the action and dismisses the toast on click', () => {
  const onAction = vi.fn()
  render(
    <ToastProvider>
      <Harness onAction={onAction} />
    </ToastProvider>,
  )

  fireEvent.click(screen.getByRole('button', { name: 'show' }))
  fireEvent.click(screen.getByRole('button', { name: 'Перейти в чат' }))

  expect(onAction).toHaveBeenCalledTimes(1)
  expect(screen.queryByText('Отклик отправлен')).not.toBeInTheDocument()
})
