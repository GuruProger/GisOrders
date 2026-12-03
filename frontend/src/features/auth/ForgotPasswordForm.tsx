import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { zodResolver } from '@/shared/lib/zodResolver'
import { Button } from '@/shared/ui/Button'
import { Field } from '@/shared/ui/Field'
import { Input } from '@/shared/ui/Input'
import { mutationErrorMessage, useForgotPassword } from './api'

// A permissive check: zod v4's built-in email regex rejects short domains
// such as `a@b.c`, which the backend (and the task's fixtures) accept.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const forgotPasswordSchema = z.object({
  email: z.string().min(1, 'Введите email').regex(EMAIL_PATTERN, 'Введите корректный email'),
})

type ForgotPasswordValues = z.infer<typeof forgotPasswordSchema>

export interface ForgotPasswordFormProps {
  /** Fired after the reset instruction is successfully requested. */
  onSuccess?: () => void
}

export function ForgotPasswordForm({ onSuccess }: ForgotPasswordFormProps = {}) {
  const [sent, setSent] = useState(false)
  const forgotPasswordMutation = useForgotPassword()
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<ForgotPasswordValues>({
    resolver: zodResolver(forgotPasswordSchema),
    defaultValues: { email: '' },
  })

  const serverError = mutationErrorMessage(
    forgotPasswordMutation.error,
    'Не удалось отправить инструкцию',
  )

  const submit = handleSubmit(async (values) => {
    try {
      await forgotPasswordMutation.mutateAsync(values.email)
      setSent(true)
      onSuccess?.()
    } catch {
      // The mutation error is rendered inside the form.
    }
  })

  if (sent) {
    return (
      <div className="flex flex-col gap-4 items-center text-center">
        <p role="status" className="text-sm text-moss-600">
          Инструкция по восстановлению пароля отправлена на указанный email.
        </p>
        <Button variant="ghost" onClick={() => setSent(false)}>
          Попробовать ещё раз
        </Button>
      </div>
    )
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
      <Field label="Email" htmlFor="forgot-password-email" error={errors.email?.message}>
        <Input
          id="forgot-password-email"
          type="email"
          autoComplete="email"
          {...register('email')}
        />
      </Field>

      {serverError && (
        <p role="alert" className="text-sm text-terracotta-600">
          {serverError}
        </p>
      )}

      <Button type="submit" loading={forgotPasswordMutation.isPending}>
        Отправить инструкцию
      </Button>
    </form>
  )
}
