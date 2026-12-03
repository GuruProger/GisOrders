import { Link, useLocation, useSearchParams } from 'react-router'
import { VerifyEmailForm } from '@/features/auth/VerifyEmailForm'
import { AuthLayout } from '@/widgets/auth-layout/AuthLayout'

export function VerifyEmailPage() {
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const token = searchParams.get('token') ?? undefined

  return (
    <AuthLayout
      title="Подтверждение email"
      subtitle="Подтвердите, что этот адрес электронной почты принадлежит вам."
      footer={
        <p>
          Уже есть аккаунт?{' '}
          <Link
            className="inline-flex min-h-11 items-center font-medium text-moss-600 underline"
            to="/login"
            state={location.state}
          >
            Войти
          </Link>
        </p>
      }
    >
      <VerifyEmailForm token={token} />
    </AuthLayout>
  )
}
