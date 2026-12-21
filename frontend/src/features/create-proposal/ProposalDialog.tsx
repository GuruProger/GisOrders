import { useEffect, useRef, useState } from 'react'
import type { Order } from '@/api/types'
import { useRoleMode } from '@/features/switch-role/model'
import { Button } from '@/shared/ui/Button'
import { Modal } from '@/shared/ui/Modal'
import { ProposalForm } from './ProposalForm'

export interface ProposalDialogProps {
  order: Order | null
  onClose(): void
  onCreated(orderId: number): void
}

function hasUnsavedChanges(dialog: HTMLDialogElement | null): boolean {
  if (!dialog) return false
  const fields = dialog.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    'input, textarea',
  )
  return Array.from(fields).some(
    (field) => field.type !== 'hidden' && field.value.trim() !== '',
  )
}

function isSubmitting(dialog: HTMLDialogElement | null): boolean {
  return Boolean(dialog?.querySelector('[aria-busy="true"]'))
}

/**
 * Map-screen response dialog: shows the proposal form for an executor, or
 * asks a customer-mode visitor to switch roles first (same rule as OrderPage).
 * It uses the shared accessible `Modal` (focus trap/return, Escape/backdrop,
 * inert background) and warns before discarding a filled form.
 */
export function ProposalDialog({ order, onClose, onCreated }: ProposalDialogProps) {
  const [mode, setMode] = useRoleMode()
  const [confirmClose, setConfirmClose] = useState(false)
  const dialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    setConfirmClose(false)
  }, [order?.id])

  function handleRequestClose(): void {
    if (confirmClose) {
      setConfirmClose(false)
      return
    }
    if (isSubmitting(dialogRef.current)) return
    if (mode === 'executor' && hasUnsavedChanges(dialogRef.current)) {
      setConfirmClose(true)
      return
    }
    onClose()
  }

  if (!order) return null

  return (
    <Modal
      open
      labelledBy="proposal-dialog-title"
      onRequestClose={handleRequestClose}
      dialogRef={dialogRef}
      dialogClassName="max-w-md p-5"
    >
      <div className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="proposal-dialog-title" className="text-lg font-semibold">
            Откликнуться
          </h2>
          <p className="mt-1 text-sm text-muted-strong">{order.title}</p>
        </div>
        <button
          type="button"
          aria-label="Закрыть"
          onClick={handleRequestClose}
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-xl text-muted-strong transition-colors hover:bg-sage-100 focus-visible:ring-2 focus-visible:ring-leaf-500 focus-visible:outline-none"
        >
          ×
        </button>
      </div>

      {confirmClose && (
        <div
          role="alertdialog"
          aria-labelledby="proposal-discard-title"
          aria-describedby="proposal-discard-description"
          className="mb-4 rounded-xl border border-terracotta-600/40 bg-terracotta-50 p-3"
        >
          <p id="proposal-discard-title" className="text-sm font-semibold text-terracotta-600">
            Закрыть форму без отправки?
          </p>
          <p id="proposal-discard-description" className="mt-1 text-sm text-forest-900">
            Введённые данные не сохранятся.
          </p>
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <Button
              variant="secondary"
              size="sm"
              autoFocus
              onClick={() => setConfirmClose(false)}
            >
              Продолжить заполнение
            </Button>
            <Button variant="danger" size="sm" onClick={onClose}>
              Закрыть без сохранения
            </Button>
          </div>
        </div>
      )}

      {mode !== 'executor' ? (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-muted-strong">
            Вы в режиме заказчика. Чтобы откликнуться на чужой заказ, переключитесь в режим
            исполнителя.
          </p>
          <Button variant="secondary" onClick={() => setMode('executor')}>
            Перейти в режим исполнителя
          </Button>
        </div>
      ) : (
        <ProposalForm
          orderId={order.id}
          maxPrice={order.max_price}
          onCreated={() => onCreated(order.id)}
        />
      )}
    </Modal>
  )
}
