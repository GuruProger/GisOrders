import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { VerifyEmailForm } from '@/features/auth/VerifyEmailForm'
import { AuthLayout } from '@/widgets/auth-layout/AuthLayout'

/**
 * Reads the one-time verification token from the `#token=<value>` fragment.
 * Tokens are never taken from the query string: query strings end up in
 * browser history and proxy access logs.
 */
function tokenFromHash(hash: string): string {
  const prefix = '#token='
  if (!hash.startsWith(prefix)) return ''

  const value = hash.slice(prefix.length).split('&')[0]
  if (!value) return ''

  try {
    return decodeURIComponent(value)
  } catch {
    return ''
  }
}

export function VerifyEmailPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const [token] = useState(() => tokenFromHash(location.hash))
  const [done, setDone] = useState(false)

  useEffect(() => {
    if (!token) return
    // Drop the one-time token from the address bar/history. The form keeps the
    // value captured in state above so it can still submit after the scrub.
    navigate(location.pathname, { replace: true })
  }, [location.pathname, navigate, token])

  if (!token) {
    return (
      <AuthLayout
        title="Ссылка недействительна"
        subtitle="В ссылке подтверждения email нет токена: она повреждена или устарела."
        footer={
          <p>
            <Link
              className="inline-flex min-h-11 items-center font-medium text-moss-600 underline"
              to="/login"
              state={location.state}
            >
              Перейти ко входу
            </Link>
          </p>
        }
      >
        <p className="text-sm text-muted-strong">
          Войдите в аккаунт и запросите новое письмо с подтверждением, если email ещё не подтверждён.
        </p>
      </AuthLayout>
    )
  }

  if (done) {
    return (
      <AuthLayout
        title="Email подтверждён"
        subtitle="Теперь можно войти в аккаунт."
        footer={
          <p>
            <Link
              className="inline-flex min-h-11 items-center font-medium text-moss-600 underline"
              to="/login"
              state={location.state}
            >
              Перейти ко входу
            </Link>
          </p>
        }
      >
        <p role="status" className="text-sm text-moss-600">
          Email успешно подтверждён.
        </p>
      </AuthLayout>
    )
  }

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
      <VerifyEmailForm token={token} onSuccess={() => setDone(true)} />
    </AuthLayout>
  )
}
