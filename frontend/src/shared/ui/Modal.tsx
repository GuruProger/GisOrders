import { useEffect, useRef, type ReactNode, type RefObject } from 'react'
import { cn } from '@/shared/lib/cn'

/** Selector for elements that can receive keyboard focus inside a dialog. */
export const MODAL_FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

function getFocusable(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(MODAL_FOCUSABLE)).filter(
    (element) => element.getAttribute('aria-hidden') !== 'true',
  )
}

export interface ModalProps {
  open: boolean
  /** id of the heading that names the dialog. */
  labelledBy: string
  onRequestClose(): void
  /** Blocks Escape, the backdrop and the native cancel event while pending. */
  closeDisabled?: boolean
  /** Element focused when the dialog opens; defaults to the first focusable child. */
  initialFocusRef?: RefObject<HTMLElement | null>
  /** Optional external ref so callers can inspect the dialog DOM (e.g. form dirtiness). */
  dialogRef?: RefObject<HTMLDialogElement | null>
  variant?: 'center' | 'sheet'
  containerClassName?: string
  backdropClassName?: string
  dialogClassName?: string
  children: ReactNode
}

/**
 * Shared accessible modal surface. Uses the native `showModal()` (top layer,
 * inert background, Escape cancel event) when available and falls back to the
 * `open` attribute plus manual `inert`/`aria-hidden` + focus trap in jsdom and
 * older environments. Besides the trap it locks body scroll, moves initial
 * focus inside, and returns focus to the trigger on close.
 */
export function Modal({
  open,
  labelledBy,
  onRequestClose,
  closeDisabled = false,
  initialFocusRef,
  dialogRef: providedDialogRef,
  variant = 'center',
  containerClassName,
  backdropClassName,
  dialogClassName,
  children,
}: ModalProps) {
  const internalDialogRef = useRef<HTMLDialogElement>(null)
  const dialogRef = providedDialogRef ?? internalDialogRef
  const onCloseRef = useRef(onRequestClose)
  const closeDisabledRef = useRef(closeDisabled)

  useEffect(() => {
    onCloseRef.current = onRequestClose
  }, [onRequestClose])

  useEffect(() => {
    closeDisabledRef.current = closeDisabled
  }, [closeDisabled])

  useEffect(() => {
    if (!open) return
    const dialog = dialogRef.current
    if (!dialog) return

    const previouslyFocused = document.activeElement
    let nativeModal = false

    if (typeof dialog.showModal === 'function') {
      try {
        if (!dialog.open) dialog.showModal()
        nativeModal = true
      } catch {
        nativeModal = false
      }
    }
    if (!dialog.hasAttribute('open')) dialog.setAttribute('open', '')

    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    // With native showModal() the browser makes the rest of the page inert.
    // In the fallback we mirror that for assistive tech and pointer/keyboard
    // interaction by marking every sibling along the ancestor chain.
    const restores: Array<() => void> = []
    if (!nativeModal) {
      let node: Element | null = dialog
      while (node) {
        const parentEl: HTMLElement | null = node.parentElement
        if (!parentEl) break
        for (const sibling of Array.from(parentEl.children)) {
          if (sibling === node || !(sibling instanceof HTMLElement)) continue
          if (['SCRIPT', 'STYLE', 'LINK', 'META', 'TEMPLATE'].includes(sibling.tagName)) continue
          const previousAriaHidden = sibling.getAttribute('aria-hidden')
          const hadInert = sibling.hasAttribute('inert')
          sibling.setAttribute('aria-hidden', 'true')
          sibling.setAttribute('inert', '')
          restores.push(() => {
            if (previousAriaHidden === null) sibling.removeAttribute('aria-hidden')
            else sibling.setAttribute('aria-hidden', previousAriaHidden)
            if (!hadInert) sibling.removeAttribute('inert')
          })
        }
        if (parentEl === document.body) break
        node = parentEl
      }
    }

    const initialTarget = initialFocusRef?.current ?? getFocusable(dialog)[0] ?? dialog
    if (typeof initialTarget.focus === 'function') initialTarget.focus()

    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        // Browsers with native modal dialogs dispatch `cancel` on Escape.
        if (nativeModal) return
        event.preventDefault()
        if (!closeDisabledRef.current) onCloseRef.current()
        return
      }
      if (event.key !== 'Tab') return

      const items = getFocusable(dialog as HTMLDialogElement)
      const first = items[0]
      const last = items[items.length - 1]
      if (!first || !last) {
        event.preventDefault()
        dialog?.focus()
        return
      }

      const active = document.activeElement
      const inside = active instanceof HTMLElement && dialog?.contains(active)

      if (event.shiftKey && (!inside || active === first)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (!inside || active === last)) {
        event.preventDefault()
        first.focus()
      }
    }

    function handleCancel(event: Event): void {
      event.preventDefault()
      if (!closeDisabledRef.current) onCloseRef.current()
    }

    document.addEventListener('keydown', handleKeyDown)
    dialog.addEventListener('cancel', handleCancel)

    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      dialog.removeEventListener('cancel', handleCancel)
      if (nativeModal) {
        try {
          if (dialog.open) dialog.close()
        } catch {
          // The dialog may already be detached during unmount.
        }
      } else {
        dialog.removeAttribute('open')
      }
      for (const restore of restores) restore()
      document.body.style.overflow = previousOverflow
      if (previouslyFocused instanceof HTMLElement) previouslyFocused.focus()
    }
  }, [open, dialogRef, initialFocusRef])

  if (!open) return null

  return (
    <div
      className={cn(
        'fixed inset-0',
        variant === 'sheet' ? 'z-40' : 'z-50',
        containerClassName,
      )}
    >
      <div
        aria-hidden="true"
        data-modal-backdrop="true"
        className={cn('absolute inset-0', backdropClassName ?? 'bg-forest-900/40')}
        onClick={() => {
          if (!closeDisabledRef.current) onCloseRef.current()
        }}
      />
      <dialog
        ref={dialogRef}
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-labelledby={labelledBy}
        className={cn(
          'z-10 max-h-[calc(100dvh-1rem)] overflow-y-auto rounded-2xl border border-line bg-card text-forest-900 shadow-xl [&::backdrop]:bg-transparent',
          variant === 'sheet'
            ? 'fixed inset-x-0 bottom-0 top-auto m-0 w-full rounded-t-2xl border-0 p-0 lg:inset-0 lg:m-auto lg:h-fit lg:rounded-2xl'
            : 'fixed inset-0 m-auto h-fit w-[calc(100%-2rem)]',
          dialogClassName,
        )}
        onClick={(event) => {
          // Native modal backdrop clicks target the dialog itself.
          if (event.target === event.currentTarget && !closeDisabledRef.current) {
            onCloseRef.current()
          }
        }}
      >
        {children}
      </dialog>
    </div>
  )
}
