import { useId, useState, type ComponentPropsWithRef } from 'react'
import { cn } from '@/shared/lib/cn'

export type PasswordInputProps = Omit<ComponentPropsWithRef<'input'>, 'type'>

/**
 * Password field with an accessible show/hide toggle (audit P3).
 *
 * The toggle is a `type="button"` element, so it never submits the surrounding
 * form, and it exposes `aria-pressed` plus a Russian label. The input keeps the
 * styling of `shared/ui/Input` so the field looks identical in every form.
 */
export function PasswordInput({ className, id, ref, ...rest }: PasswordInputProps) {
  const [visible, setVisible] = useState(false)
  const generatedId = useId()
  const inputId = id ?? generatedId

  return (
    <div className="relative">
      <input
        {...rest}
        ref={ref}
        id={inputId}
        type={visible ? 'text' : 'password'}
        className={cn(
          'min-h-11 w-full rounded-xl border border-line bg-card pl-3 pr-24 text-base text-forest-900 placeholder:text-muted-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-leaf-500 aria-invalid:border-terracotta-600',
          className,
        )}
      />
      <button
        type="button"
        aria-pressed={visible}
        aria-controls={inputId}
        onClick={() => setVisible((value) => !value)}
        className="absolute inset-y-0 right-0 flex min-h-11 min-w-11 items-center justify-center rounded-r-xl px-3 text-sm font-medium text-moss-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-leaf-500"
      >
        {/* The accessible name comes from the text, not `aria-label`: a
            substring `getByLabel('Пароль')` in e2e then matches only the input. */}
        <span className="sr-only">{visible ? 'Скрыть пароль' : 'Показать пароль'}</span>
        <span aria-hidden="true">{visible ? 'Скрыть' : 'Показать'}</span>
      </button>
    </div>
  )
}
