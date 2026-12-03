import { useNavigate, useSearchParams } from 'react-router'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { zodResolver } from '@/shared/lib/zodResolver'
import { Button } from '@/shared/ui/Button'
import { Field } from '@/shared/ui/Field'
import { Input } from '@/shared/ui/Input'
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
}

export function ResetPasswordForm({ token: tokenProp }: ResetPasswordFormProps) {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const token = tokenProp ?? searchParams.get('token') ?? ''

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
      navigate('/login')
    } catch {
      // The mutation error is rendered inside the form.
    }
  })

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
      <input type="hidden" {...register('token')} />

      <Field label="Пароль" htmlFor="reset-password" error={errors.new_password?.message}>
        <Input
          id="reset-password"
          type="password"
          autoComplete="new-password"
          {...register('new_password')}
        />
      </Field>

      <Field
        label="Подтвердите пароль"
        htmlFor="reset-password-confirm"
        error={errors.confirm_password?.message}
      >
        <Input
          id="reset-password-confirm"
          type="password"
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
