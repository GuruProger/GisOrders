import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { ResetPasswordForm } from '@/features/auth/ResetPasswordForm'
import { AuthLayout } from '@/widgets/auth-layout/AuthLayout'

/**
 * Reads the one-time reset token from the `#token=<value>` fragment. Tokens are
 * never taken from the query string: query strings end up in browser history
 * and proxy access logs.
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

export function ResetPasswordPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const [token] = useState(() => tokenFromHash(location.hash))

  useEffect(() => {
    if (!token) return
    // Drop the one-time token from the address bar/history. The form keeps the
    // value captured in state above so it can still submit after the scrub.
    navigate(location.pathname, { replace: true })
  }, [location.pathname, navigate, token])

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
      <ResetPasswordForm token={token || undefined} />
    </AuthLayout>
  )
}
