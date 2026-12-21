import { Link, useLocation } from 'react-router'
import { useSession } from '@/features/auth/session'
import { useRoleMode } from '@/features/switch-role/model'
import { RoleSwitch } from '@/features/switch-role/RoleSwitch'
import { Avatar } from '@/shared/ui/Avatar'

/**
 * Sticky app header: brand, create-order action, role switch and the avatar.
 *
 * Widths 400–430 px are the tightest fit: the role switch, the create-order
 * action and the avatar must share one row, so the CTA collapses to its icon
 * below 480 px and the header clips instead of scrolling horizontally.
 */
export function Header() {
  const user = useSession((state) => state.user)
  const [mode] = useRoleMode()
  const { pathname } = useLocation()
  const isAdminArea = pathname === '/admin' || pathname.startsWith('/admin/')

  return (
    <header
      role="banner"
      className="sticky top-0 z-[var(--z-header)] overflow-x-clip border-b border-line bg-card pt-[env(safe-area-inset-top)]"
    >
      <div className="mx-auto flex min-h-16 w-full min-w-0 max-w-6xl items-center gap-2 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] max-[359px]:gap-1 max-[359px]:pl-[max(0.75rem,env(safe-area-inset-left))] max-[359px]:pr-[max(0.75rem,env(safe-area-inset-right))]">
        <Link
          to="/"
          aria-label="GisOrders — на главную"
          className="flex min-h-11 min-w-0 shrink items-center gap-2 rounded-lg font-semibold text-forest-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-leaf-500"
        >
          <span
            aria-hidden="true"
            className="grid size-8 shrink-0 place-items-center rounded-full bg-moss-600 text-sm font-bold text-white"
          >
            G
          </span>
          <span className="hidden text-lg sm:inline">GisOrders</span>
        </Link>

        <div className="ml-auto flex min-w-0 shrink-0 items-center gap-2 max-[359px]:gap-1">
          {isAdminArea ? (
            <span className="inline-flex min-h-11 items-center rounded-full bg-sage-100 px-3 text-xs font-semibold whitespace-nowrap text-moss-600 sm:text-sm">
              Администратор
            </span>
          ) : (
            <RoleSwitch />
          )}

          {mode === 'customer' && (
            <Link
              to="/orders/new"
              aria-label="Создать заказ"
              className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1 rounded-xl bg-moss-600 px-3 text-sm font-medium whitespace-nowrap text-white transition-colors hover:bg-leaf-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-leaf-500 max-[479px]:w-11 max-[479px]:px-0"
            >
              <span aria-hidden="true" className="text-base leading-none">+</span>
              <span className="max-[479px]:hidden">Создать заказ</span>
            </Link>
          )}

          <Link
            to="/profile"
            aria-label="Открыть профиль"
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-leaf-500"
          >
            <Avatar name={user?.username} />
          </Link>
        </div>
      </div>
    </header>
  )
}
