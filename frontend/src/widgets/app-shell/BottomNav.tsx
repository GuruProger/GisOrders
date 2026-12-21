import { NavLink } from 'react-router'
import type { RoleMode } from '@/features/switch-role/model'
import { cn } from '@/shared/lib/cn'
import { UnreadBadge } from '@/shared/ui/UnreadBadge'
import { NavIcon } from './NavIcon'
import { navItems, type NavItem } from './nav-items'

export interface BottomNavProps {
  mode: RoleMode
  /** Whether the current user is an administrator; shows admin links. */
  isAdmin: boolean
  /** Unread messages total; only the chat item renders it. */
  unreadCount?: number
}

/**
 * Active state is not colour-only: the tab also gets a thicker top border and
 * semibold label, so it stays recognisable in bright sunlight and for users
 * with colour vision deficiencies. `NavLink` adds `aria-current="page"`.
 */
const linkClasses = ({ isActive }: { isActive: boolean }): string =>
  cn(
    'flex min-h-16 flex-col items-center justify-center gap-1 border-t-2 px-1 text-center text-xs leading-tight transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-leaf-500',
    isActive
      ? 'border-moss-600 bg-sage-50 font-semibold text-moss-600'
      : 'border-transparent font-medium text-muted-strong hover:text-moss-600',
  )

function NavItemLink({ item, unreadCount }: { item: NavItem; unreadCount: number }) {
  return (
    <NavLink to={item.to} end={item.end} className={linkClasses}>
      <NavIcon name={item.icon} />
      <span>{item.label}</span>
      {item.to === '/chats' ? <UnreadBadge count={unreadCount} /> : null}
    </NavLink>
  )
}

/** Fixed bottom navigation shown below the 1024 px breakpoint. */
export function BottomNav({ mode, isAdmin, unreadCount = 0 }: BottomNavProps) {
  const items = navItems(mode, isAdmin)
  const adminItems = items.filter((item) => item.section === 'admin')
  const primaryItems = items.filter((item) => item.section !== 'admin')

  return (
    <nav
      role="navigation"
      aria-label="Основная навигация"
      className="fixed inset-x-0 bottom-0 z-[var(--z-nav)] border-t border-line bg-card pb-[env(safe-area-inset-bottom)]"
    >
      {adminItems.length > 0 && (
        <ul
          aria-label="Администрирование"
          className={cn(
            'mx-auto grid max-w-6xl grid-cols-4 border-b border-line bg-sage-50',
            'pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]',
          )}
        >
          {adminItems.map((item) => (
            <li key={item.to} className="min-w-0">
              <NavItemLink item={item} unreadCount={unreadCount} />
            </li>
          ))}
        </ul>
      )}

      <ul
        aria-label="Основные разделы"
        className={cn(
          'mx-auto grid max-w-6xl grid-cols-5',
          'pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]',
        )}
      >
        {primaryItems.map((item) => (
          <li key={item.to} className="min-w-0">
            <NavItemLink item={item} unreadCount={unreadCount} />
          </li>
        ))}
      </ul>
    </nav>
  )
}
