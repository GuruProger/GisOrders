import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { ConfirmDialog } from './ConfirmDialog'

test('renders description, children and actions with an accessible name', () => {
  render(
    <ConfirmDialog
      open
      title="Закрыть заказ?"
      description="Заказ будет закрыт."
      confirmLabel="Закрыть заказ"
      onConfirm={vi.fn()}
      onCancel={vi.fn()}
    >
      <label htmlFor="reason">
        Причина
        <input id="reason" />
      </label>
    </ConfirmDialog>,
  )

  const dialog = screen.getByRole('dialog', { name: 'Закрыть заказ?' })
  expect(dialog).toHaveAttribute('aria-modal', 'true')
  expect(within(dialog).getByText('Заказ будет закрыт.')).toBeInTheDocument()
  expect(within(dialog).getByLabelText(/Причина/)).toBeInTheDocument()
  expect(within(dialog).getByRole('button', { name: 'Отмена' })).toHaveFocus()
})

test('closes on escape, returns focus to the trigger and traps Tab', async () => {
  function Harness() {
    const [open, setOpen] = useState(false)
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Открыть
        </button>
        <ConfirmDialog
          open={open}
          title="Удалить заказ?"
          confirmLabel="Удалить"
          tone="danger"
          onConfirm={vi.fn()}
          onCancel={() => setOpen(false)}
        />
      </>
    )
  }

  render(<Harness />)
  const trigger = screen.getByRole('button', { name: 'Открыть' })
  trigger.focus()
  await userEvent.click(trigger)

  const dialog = screen.getByRole('dialog', { name: 'Удалить заказ?' })
  expect(dialog).toContainElement(document.activeElement as HTMLElement)

  const confirm = within(dialog).getByRole('button', { name: 'Удалить' })
  const cancel = within(dialog).getByRole('button', { name: 'Отмена' })
  confirm.focus()
  await userEvent.keyboard('{Tab}')
  expect(cancel).toHaveFocus()
  await userEvent.keyboard('{Shift>}{Tab}{/Shift}')
  expect(confirm).toHaveFocus()

  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(trigger).toHaveFocus()
})

test('backdrop click cancels and pending blocks dismissal', async () => {
  const onCancel = vi.fn()
  const { rerender } = render(
    <ConfirmDialog
      open
      title="Удалить?"
      confirmLabel="Удалить"
      onConfirm={vi.fn()}
      onCancel={onCancel}
    />,
  )

  const backdrop = document.querySelector('[data-modal-backdrop="true"]')
  expect(backdrop).not.toBeNull()
  await userEvent.click(backdrop as HTMLElement)
  expect(onCancel).toHaveBeenCalledTimes(1)

  onCancel.mockClear()
  rerender(
    <ConfirmDialog
      open
      pending
      title="Удалить?"
      confirmLabel="Удалить"
      onConfirm={vi.fn()}
      onCancel={onCancel}
    />,
  )

  await userEvent.keyboard('{Escape}')
  await userEvent.click(backdrop as HTMLElement)
  expect(onCancel).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Отмена' })).toBeDisabled()
  expect(screen.getByRole('button', { name: /Удалить/ })).toBeDisabled()
})
