import { Link, useLocation, useSearchParams } from 'react-router'
import { ResetPasswordForm } from '@/features/auth/ResetPasswordForm'
import { AuthLayout } from '@/widgets/auth-layout/AuthLayout'

export function ResetPasswordPage() {
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const token = searchParams.get('token') ?? undefined

  return (
    <AuthLayout
      title="Новый пароль"
      subtitle="Придумайте надёжный пароль и подтвердите его."
      footer={
        <p>
          Есть аккаунт?{' '}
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
      <ResetPasswordForm token={token} />
    </AuthLayout>
  )
}
