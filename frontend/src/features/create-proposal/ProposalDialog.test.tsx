import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import type { Order } from '@/api/types'
import { setRoleMode } from '@/features/switch-role/model'
import { server } from '@/test/msw'
import { TestProviders } from '@/test/providers'
import { ProposalDialog } from './ProposalDialog'

const order: Order = {
  id: 1,
  title: 'Спилить сухое дерево',
  description: 'Дерево во дворе',
  min_price: 2000,
  max_price: 3000,
  deadline: '2027-12-01T10:00:00Z',
  address: 'Москва, ул. Лесная, 1',
  tree_type: 'сосна',
  tree_height: 12,
  tree_diameter: 35,
  photos: null,
  status: 'open',
  created_at: '2026-10-01T10:00:00Z',
  closed_at: null,
  executor_confirmed_at: null,
  cancellation_reason: null,
  customer_id: 2,
  accepted_proposal_id: null,
  lat: 55.7658,
  lon: 37.6173,
  proposals_count: 3,
}

const createdProposal = {
  id: 40,
  proposed_price: 2500,
  message: null,
  created_at: '2026-12-20T10:00:00Z',
  order_id: 1,
  executor_id: 3,
  status: 'pending' as const,
}

function renderDialog(onClose = vi.fn(), onCreated = vi.fn()) {
  function Harness() {
    const [openOrder, setOpenOrder] = useState<Order | null>(null)
    return (
      <>
        <button type="button" onClick={() => setOpenOrder(order)}>
          Открыть отклик
        </button>
        <ProposalDialog
          order={openOrder}
          onCreated={onCreated}
          onClose={() => {
            onClose()
            setOpenOrder(null)
          }}
        />
      </>
    )
  }

  render(<Harness />, { wrapper: TestProviders })
  return { onClose, onCreated }
}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))

beforeEach(() => {
  setRoleMode('executor')
})

afterEach(() => {
  server.resetHandlers()
})

afterAll(() => server.close())

test('traps Tab, closes on escape and returns focus to the trigger', async () => {
  const { onClose } = renderDialog()

  const trigger = screen.getByRole('button', { name: 'Открыть отклик' })
  trigger.focus()
  await userEvent.click(trigger)

  const dialog = screen.getByRole('dialog', { name: 'Откликнуться' })
  expect(dialog).toContainElement(document.activeElement as HTMLElement)

  const close = within(dialog).getByRole('button', { name: 'Закрыть' })
  const submit = within(dialog).getByRole('button', { name: 'Откликнуться' })
  expect(close).toHaveFocus()

  await userEvent.keyboard('{Shift>}{Tab}{/Shift}')
  expect(submit).toHaveFocus()
  await userEvent.keyboard('{Tab}')
  expect(close).toHaveFocus()

  await userEvent.keyboard('{Escape}')

  expect(onClose).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(trigger).toHaveFocus()
})

test('warns before closing a filled form and keeps entered data when continuing', async () => {
  const { onClose } = renderDialog()

  await userEvent.click(screen.getByRole('button', { name: 'Открыть отклик' }))
  const dialog = screen.getByRole('dialog', { name: 'Откликнуться' })
  const price = within(dialog).getByLabelText('Ваша цена')
  await userEvent.type(price, '2500')

  await userEvent.keyboard('{Escape}')
  expect(within(dialog).getByText('Закрыть форму без отправки?')).toBeInTheDocument()
  expect(onClose).not.toHaveBeenCalled()

  await userEvent.click(within(dialog).getByRole('button', { name: 'Продолжить заполнение' }))
  expect(within(dialog).queryByText('Закрыть форму без отправки?')).not.toBeInTheDocument()
  expect(price).toHaveValue(2500)

  await userEvent.click(document.querySelector('[data-modal-backdrop="true"]') as HTMLElement)
  expect(within(dialog).getByText('Закрыть форму без отправки?')).toBeInTheDocument()

  await userEvent.click(within(dialog).getByRole('button', { name: 'Закрыть без сохранения' }))
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('blocks escape while the proposal is being submitted', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  server.use(
    http.post('/api/v1/orders/1/proposals', async () => {
      await gate
      return HttpResponse.json(createdProposal)
    }),
  )
  const { onCreated } = renderDialog()

  await userEvent.click(screen.getByRole('button', { name: 'Открыть отклик' }))
  const dialog = screen.getByRole('dialog', { name: 'Откликнуться' })
  await userEvent.type(within(dialog).getByLabelText('Ваша цена'), '2500')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Откликнуться' }))

  await vi.waitFor(() =>
    expect(within(dialog).getByRole('button', { name: 'Откликнуться' })).toHaveAttribute(
      'aria-busy',
      'true',
    ),
  )

  await userEvent.keyboard('{Escape}')
  expect(screen.getByRole('dialog', { name: 'Откликнуться' })).toBeInTheDocument()
  expect(screen.queryByText('Закрыть форму без отправки?')).not.toBeInTheDocument()

  release()
  await vi.waitFor(() => expect(onCreated).toHaveBeenCalledWith(1))
})
