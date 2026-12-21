import { act, fireEvent, render, screen } from '@testing-library/react'
import { ToastProvider, useToast } from './providers'

function Harness({ onAction }: { onAction: () => void }) {
  const toast = useToast()
  return (
    <>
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
      <button type="button" onClick={() => toast.show('Не удалось сохранить изменения')}>
        show-error
      </button>
    </>
  )
}

function renderHarness(onAction = vi.fn()) {
  render(
    <ToastProvider>
      <Harness onAction={onAction} />
    </ToastProvider>,
  )
  return onAction
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

test('keeps an action toast visible for the requested duration', () => {
  renderHarness()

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
  const onAction = renderHarness()

  fireEvent.click(screen.getByRole('button', { name: 'show' }))
  fireEvent.click(screen.getByRole('button', { name: 'Перейти в чат' }))

  expect(onAction).toHaveBeenCalledTimes(1)
  expect(screen.queryByText('Отклик отправлен')).not.toBeInTheDocument()
})

test('success toasts stay in a polite status region for existing flows', () => {
  renderHarness()

  fireEvent.click(screen.getByRole('button', { name: 'show' }))

  const status = screen.getByRole('status')
  expect(status).toHaveTextContent('Отклик отправлен')
  expect(status).toHaveAttribute('aria-live', 'polite')
})

test('error toasts are announced as alerts', () => {
  renderHarness()

  fireEvent.click(screen.getByRole('button', { name: 'show-error' }))

  const alert = screen.getByRole('alert')
  expect(alert).toHaveTextContent('Не удалось сохранить изменения')
  expect(alert).toHaveAttribute('aria-live', 'assertive')
})

test('hovering pauses auto-dismiss and leaving resumes the remaining time', () => {
  renderHarness()

  fireEvent.click(screen.getByRole('button', { name: 'show' }))
  act(() => {
    vi.advanceTimersByTime(3_000)
  })

  const toast = screen.getByRole('status')
  fireEvent.mouseEnter(toast)
  act(() => {
    vi.advanceTimersByTime(20_000)
  })
  expect(screen.getByText('Отклик отправлен')).toBeInTheDocument()

  fireEvent.mouseLeave(toast)
  act(() => {
    vi.advanceTimersByTime(4_999)
  })
  expect(screen.getByText('Отклик отправлен')).toBeInTheDocument()

  act(() => {
    vi.advanceTimersByTime(1)
  })
  expect(screen.queryByText('Отклик отправлен')).not.toBeInTheDocument()
})

test('focusing the toast pauses auto-dismiss until focus leaves', () => {
  renderHarness()

  fireEvent.click(screen.getByRole('button', { name: 'show' }))
  const closeButton = screen.getByRole('button', { name: 'Закрыть уведомление' })
  fireEvent.focus(closeButton)

  act(() => {
    vi.advanceTimersByTime(20_000)
  })
  expect(screen.getByText('Отклик отправлен')).toBeInTheDocument()

  fireEvent.blur(closeButton)
  act(() => {
    vi.advanceTimersByTime(8_000)
  })
  expect(screen.queryByText('Отклик отправлен')).not.toBeInTheDocument()
})

test('the close button dismisses the toast immediately', () => {
  renderHarness()

  fireEvent.click(screen.getByRole('button', { name: 'show' }))
  fireEvent.click(screen.getByRole('button', { name: 'Закрыть уведомление' }))

  expect(screen.queryByText('Отклик отправлен')).not.toBeInTheDocument()
})
