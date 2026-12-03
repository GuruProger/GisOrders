import { Link, useLocation } from 'react-router'
import { ForgotPasswordForm } from '@/features/auth/ForgotPasswordForm'
import { AuthLayout } from '@/widgets/auth-layout/AuthLayout'

export function ForgotPasswordPage() {
  const location = useLocation()

  return (
    <AuthLayout
      title="Восстановление пароля"
      subtitle="Введите email, и мы пришлём инструкцию по созданию нового пароля."
      footer={
        <p>
          Вспомнили пароль?{' '}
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
      <ForgotPasswordForm />
    </AuthLayout>
  )
}
