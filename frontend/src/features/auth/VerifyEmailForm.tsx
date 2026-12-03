import { useNavigate, useSearchParams } from 'react-router'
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
}

export function VerifyEmailForm({ token: tokenProp }: VerifyEmailFormProps) {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const token = tokenProp ?? searchParams.get('token') ?? ''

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
      navigate('/login')
    } catch {
      // The mutation error is rendered inside the form.
    }
  })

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
