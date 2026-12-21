import { useState } from 'react'
import { Link } from 'react-router'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { zodResolver } from '@/shared/lib/zodResolver'
import { Button } from '@/shared/ui/Button'
import { Field } from '@/shared/ui/Field'
import { PasswordInput } from '@/shared/ui/PasswordInput'
import { mutationErrorMessage, useResetPassword } from './api'

const PASSWORD_UPPER = /[A-ZА-ЯЁ]/
const PASSWORD_DIGIT = /\d/

const resetPasswordSchema = z
  .object({
    token: z.string(),
    new_password: z
      .string()
      .min(8, 'Пароль должен содержать минимум 8 символов')
      .regex(PASSWORD_UPPER, 'Пароль должен содержать заглавную букву')
      .regex(PASSWORD_DIGIT, 'Пароль должен содержать цифру'),
    confirm_password: z.string().min(1, 'Подтвердите пароль'),
  })
  .refine((data) => data.new_password === data.confirm_password, {
    message: 'Пароли не совпадают',
    path: ['confirm_password'],
  })

type ResetPasswordValues = z.infer<typeof resetPasswordSchema>

export interface ResetPasswordFormProps {
  /** Одноразовый токен из ссылки в письме о восстановлении пароля. */
  token?: string
  /**
   * Called after a successful reset. The page renders its own success screen;
   * without the callback the form shows a success state with a login link.
   */
  onSuccess?: () => void
}

export function ResetPasswordForm({ token: tokenProp, onSuccess }: ResetPasswordFormProps) {
  const token = tokenProp?.trim() ?? ''
  const [done, setDone] = useState(false)

  const resetPasswordMutation = useResetPassword()
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<ResetPasswordValues>({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: { token, new_password: '', confirm_password: '' },
  })

  const serverError = mutationErrorMessage(
    resetPasswordMutation.error,
    'Не удалось сбросить пароль',
  )

  const submit = handleSubmit(async (values) => {
    try {
      await resetPasswordMutation.mutateAsync({
        token: values.token,
        new_password: values.new_password,
      })
      if (onSuccess) onSuccess()
      else setDone(true)
    } catch {
      // The mutation error is rendered inside the form.
    }
  })

  // A missing token means the link is broken, not that the token is empty:
  // never render an active form that would send `{ token: '' }` to the API.
  if (!token) {
    return (
      <div className="flex flex-col gap-3">
        <p role="alert" className="text-sm text-terracotta-600">
          Ссылка для сброса пароля недействительна. Запросите новое письмо.
        </p>
        <Link
          className="inline-flex min-h-11 items-center font-medium text-moss-600 underline"
          to="/forgot-password"
        >
          Запросить новую ссылку
        </Link>
      </div>
    )
  }

  if (done) {
    return (
      <div className="flex flex-col gap-4 items-center text-center">
        <p role="status" className="text-sm text-moss-600">
          Пароль успешно изменён. Войдите с новым паролем.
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
      <input type="hidden" {...register('token')} />

      <Field label="Пароль" htmlFor="reset-password" error={errors.new_password?.message}>
        <PasswordInput
          id="reset-password"
          autoComplete="new-password"
          {...register('new_password')}
        />
      </Field>

      <Field
        label="Подтвердите пароль"
        htmlFor="reset-password-confirm"
        error={errors.confirm_password?.message}
      >
        <PasswordInput
          id="reset-password-confirm"
          autoComplete="new-password"
          {...register('confirm_password')}
        />
      </Field>

      {serverError && (
        <p role="alert" className="text-sm text-terracotta-600">
          {serverError}
        </p>
      )}

      <Button type="submit" loading={resetPasswordMutation.isPending}>
        Сбросить пароль
      </Button>
    </form>
  )
}
