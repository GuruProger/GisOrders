import { useEffect } from 'react'
import type { Order } from '@/api/types'
import { useRoleMode } from '@/features/switch-role/model'
import { Button } from '@/shared/ui/Button'
import { ProposalForm } from './ProposalForm'

export interface ProposalDialogProps {
  order: Order | null
  onClose(): void
  onCreated(orderId: number): void
}

/**
 * Map-screen response dialog: shows the proposal form for an executor, or
 * asks a customer-mode visitor to switch roles first (same rule as OrderPage).
 */
export function ProposalDialog({ order, onClose, onCreated }: ProposalDialogProps) {
  const [mode, setMode] = useRoleMode()

  useEffect(() => {
    if (!order) return
    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [order, onClose])

  if (!order) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-forest-900/40"
        onClick={onClose}
      />
      <dialog
        open
        aria-modal="true"
        aria-labelledby="proposal-dialog-title"
        className="relative z-10 max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-2xl border border-line bg-card p-5 text-forest-900 shadow-xl"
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
            onClick={onClose}
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-xl text-muted-strong transition-colors hover:bg-sage-100 focus-visible:ring-2 focus-visible:ring-leaf-500 focus-visible:outline-none"
          >
            ×
          </button>
        </div>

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
      </dialog>
    </div>
  )
}
