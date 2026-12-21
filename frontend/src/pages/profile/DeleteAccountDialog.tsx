import { useMutation } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { useToast } from '@/app/providers'
import { mutationErrorMessage } from '@/features/auth/api'
import { deleteAccount } from '@/features/auth/profile-api'
import { useSession } from '@/features/auth/session'
import { Button } from '@/shared/ui/Button'
import { Field } from '@/shared/ui/Field'
import { Input } from '@/shared/ui/Input'
import { Modal } from '@/shared/ui/Modal'

const CONFIRMATION_WORD = 'удалить'

export interface DeleteAccountDialogProps {
  open: boolean
  onClose(): void
}

/**
 * Irreversible account deletion on top of the shared accessible `Modal`, with
 * a typed confirmation gate: the destructive button stays disabled until the
 * user types «удалить» (case-insensitive, surrounding spaces ignored) and
 * enters the current password, which the backend verifies.
 */
export function DeleteAccountDialog({ open, onClose }: DeleteAccountDialogProps) {
  const [confirmation, setConfirmation] = useState('')
  const [password, setPassword] = useState('')
  const navigate = useNavigate()
  const toast = useToast()
  const clearSession = useSession((state) => state.clear)

  const mutation = useMutation({
    mutationFn: deleteAccount,
    onSuccess: () => {
      toast.show('Аккаунт удалён')
      clearSession()
      navigate('/login')
    },
  })

  // A fresh dialog starts without the previous attempt's word, password or error.
  useEffect(() => {
    if (!open) return
    setConfirmation('')
    setPassword('')
    mutation.reset()
    // Reset only when the dialog opens; `mutation` changes on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  if (!open) return null

  const confirmed = confirmation.trim().toLowerCase() === CONFIRMATION_WORD
  const canDelete = confirmed && password.length > 0
  const error = mutationErrorMessage(mutation.error, 'Не удалось удалить аккаунт')

  function cancel(): void {
    if (mutation.isPending) return
    onClose()
  }

  return (
    <Modal
      open={open}
      labelledBy="delete-account-title"
      onRequestClose={cancel}
      closeDisabled={mutation.isPending}
      dialogClassName="max-w-sm p-5"
    >
      <h2 id="delete-account-title" className="text-lg font-semibold">
        Удаление аккаунта
      </h2>
      <p className="mt-2 text-sm text-muted-strong">
        Действие необратимо. Вместе с аккаунтом будут удалены ваши заказы, отклики и чаты.
      </p>

      <Field
        label="Введите «удалить»"
        htmlFor="delete-account-confirmation"
        hint="Без учёта регистра"
        className="mt-4"
      >
        <Input
          id="delete-account-confirmation"
          autoComplete="off"
          value={confirmation}
          onChange={(event) => {
            setConfirmation(event.target.value)
            mutation.reset()
          }}
        />
      </Field>

      <Field
        label="Текущий пароль"
        htmlFor="delete-account-password"
        className="mt-4"
      >
        <Input
          id="delete-account-password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(event) => {
            setPassword(event.target.value)
            mutation.reset()
          }}
        />
      </Field>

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
          type="button"
          onClick={cancel}
          disabled={mutation.isPending}
          className="inline-flex min-h-11 items-center justify-center rounded-xl px-4 font-medium text-moss-600 transition-colors hover:bg-sage-100 focus-visible:ring-2 focus-visible:ring-leaf-500 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-60"
        >
          Отмена
        </button>
        <Button
          variant="danger"
          disabled={!canDelete}
          loading={mutation.isPending}
          onClick={() => mutation.mutate(password)}
        >
          Удалить навсегда
        </Button>
      </div>
    </Modal>
  )
}
