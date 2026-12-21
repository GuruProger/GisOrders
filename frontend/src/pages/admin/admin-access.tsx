import type { ReactNode } from 'react'
import { useSession } from '@/features/auth/session'
import { Button } from '@/shared/ui/Button'
import { Card } from '@/shared/ui/Card'

/**
 * Admin pages share one guard model:
 * - `loading` — the session is still being restored;
 * - `profile-unavailable` — the token restored but `GET /users/me` failed, so
 *   the admin flag is unknown and «Доступ запрещён» would be wrong;
 * - `forbidden` — an authenticated non-admin;
 * - `granted` — an authenticated administrator.
 */
export type AdminAccess = 'loading' | 'profile-unavailable' | 'forbidden' | 'granted'

export function useAdminAccess(): AdminAccess {
  const status = useSession((state) => state.status)
  const user = useSession((state) => state.user)

  if (status === 'loading') return 'loading'
  if (status === 'authenticated' && user === null) return 'profile-unavailable'
  return user?.is_admin ? 'granted' : 'forbidden'
}

/** A full page reload is the only way to retry the one-shot session restore. */
export function retrySession(): void {
  if (typeof window !== 'undefined') window.location.reload()
}

export function AdminPageHeading({ children }: { children: ReactNode }) {
  return <h1 className="text-xl font-semibold text-forest-900">{children}</h1>
}

/** Loading / profile / forbidden states keep the same `<h1>` as the list. */
export function AdminPageState({
  title,
  message,
  retry,
}: {
  title: string
  message: string
  retry?: boolean
}) {
  return (
    <Card>
      <div className="flex flex-col gap-3">
        <AdminPageHeading>{title}</AdminPageHeading>
        <p role="status" className="text-muted-strong">
          {message}
        </p>
        {retry && (
          <Button className="self-start" variant="secondary" onClick={retrySession}>
            Повторить
          </Button>
        )}
      </div>
    </Card>
  )
}

export function AdminListError({
  title,
  message,
  onRetry,
}: {
  title: string
  message: string
  onRetry: () => void
}) {
  return (
    <Card className="p-4">
      <div className="flex flex-col gap-3">
        <AdminPageHeading>{title}</AdminPageHeading>
        <p className="text-muted-strong">{message}</p>
        <Button className="self-start" variant="secondary" onClick={onRetry}>
          Повторить
        </Button>
      </div>
    </Card>
  )
}
