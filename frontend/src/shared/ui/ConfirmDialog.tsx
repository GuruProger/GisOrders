import { useId, useRef, type ReactNode } from 'react'
import { Modal } from './Modal'
import { Button } from './Button'

export interface ConfirmDialogProps {
  open: boolean
  title: string
  description?: ReactNode
  /** Extra body content between description and actions (inputs, warnings). */
  children?: ReactNode
  confirmLabel: string
  cancelLabel?: string
  tone?: 'primary' | 'danger'
  pending?: boolean
  error?: string | null
  onConfirm(): void
  onCancel(): void
}

/**
 * Confirmation dialog on top of the shared accessible `Modal`: focus is
 * trapped and returned to the trigger, Escape and the backdrop cancel, body
 * scroll is locked and the background is inert while open. While `pending`
 * the dialog cannot be dismissed.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  children,
  confirmLabel,
  cancelLabel = 'Отмена',
  tone = 'primary',
  pending = false,
  error = null,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()

  if (!open) return null

  return (
    <Modal
      open={open}
      labelledBy={titleId}
      onRequestClose={onCancel}
      closeDisabled={pending}
      initialFocusRef={cancelRef}
      dialogClassName="w-[calc(100%-2rem)] max-w-sm p-5"
    >
      <h2 id={titleId} className="text-lg font-semibold">
        {title}
      </h2>
      {description && <div className="mt-2 text-sm text-muted-strong">{description}</div>}
      {children && <div className="mt-3">{children}</div>}
      {error && (
        <p
          role="alert"
          className="mt-3 rounded-lg bg-terracotta-50 px-3 py-2 text-sm text-terracotta-600"
        >
          {error}
        </p>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <button
          ref={cancelRef}
          type="button"
          disabled={pending}
          onClick={onCancel}
          className="inline-flex min-h-11 items-center justify-center rounded-xl px-4 font-medium text-moss-600 transition-colors hover:bg-sage-100 focus-visible:ring-2 focus-visible:ring-leaf-500 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-60"
        >
          {cancelLabel}
        </button>
        <Button
          variant={tone === 'danger' ? 'danger' : 'primary'}
          loading={pending}
          onClick={onConfirm}
        >
          {confirmLabel}
        </Button>
      </div>
    </Modal>
  )
}
