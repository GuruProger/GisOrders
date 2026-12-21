import { useState } from 'react'
import { Link } from 'react-router'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { zodResolver } from '@/shared/lib/zodResolver'
import { Button } from '@/shared/ui/Button'
import { Field } from '@/shared/ui/Field'
import { Input } from '@/shared/ui/Input'
import { mutationErrorMessage, useVerifyEmail } from './api'

const verifyEmailSchema = z.object({
  token: z.string(),
})

type VerifyEmailValues = z.infer<typeof verifyEmailSchema>

export interface VerifyEmailFormProps {
  /** Одноразовый токен из письма с подтверждением email. */
  token?: string
  /**
   * Called after a successful verification. The page renders its own success
   * screen; without the callback the form shows a success state with a link.
   */
  onSuccess?: () => void
}

export function VerifyEmailForm({ token: tokenProp, onSuccess }: VerifyEmailFormProps) {
  const token = tokenProp?.trim() ?? ''
  const [done, setDone] = useState(false)

  const verifyEmailMutation = useVerifyEmail()
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<VerifyEmailValues>({
    resolver: zodResolver(verifyEmailSchema),
    defaultValues: { token },
  })

  const serverError = mutationErrorMessage(
    verifyEmailMutation.error,
    'Не удалось подтвердить email',
  )

  const submit = handleSubmit(async (values) => {
    try {
      await verifyEmailMutation.mutateAsync(values.token)
      if (onSuccess) onSuccess()
      else setDone(true)
    } catch {
      // The mutation error is rendered inside the form.
    }
  })

  // Without a token the link is broken: show an invalid-link state instead of
  // an active form that would POST an empty token.
  if (!token) {
    return (
      <div className="flex flex-col gap-3">
        <p role="alert" className="text-sm text-terracotta-600">
          Ссылка подтверждения email недействительна. Войдите в аккаунт или запросите новое письмо.
        </p>
        <Link
          className="inline-flex min-h-11 items-center font-medium text-moss-600 underline"
          to="/login"
        >
          Войти
        </Link>
      </div>
    )
  }

  if (done) {
    return (
      <div className="flex flex-col gap-4 items-center text-center">
        <p role="status" className="text-sm text-moss-600">
          Email успешно подтверждён. Теперь можно войти.
        </p>
        <Link
          className="inline-flex min-h-11 items-center font-medium text-moss-600 underline"
          to="/login"
        >
          Войти
        </Link>
      </div>
    )
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
      <Field
        label="Токен подтверждения"
        htmlFor="verify-email-token"
        error={errors.token?.message}
      >
        <Input
          id="verify-email-token"
          type="text"
          autoComplete="off"
          {...register('token')}
        />
      </Field>

      {serverError && (
        <p role="alert" className="text-sm text-terracotta-600">
          {serverError}
        </p>
      )}

      <Button type="submit" loading={verifyEmailMutation.isPending}>
        Подтвердить
      </Button>
    </form>
  )
}
