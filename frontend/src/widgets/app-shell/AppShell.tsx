import { useQuery } from '@tanstack/react-query'
import { Fragment, useEffect, useRef, useSyncExternalStore } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router'
import { fetchUnreadCount } from '@/api/chats'
import { qk } from '@/api/queryKeys'
import { routeTitleFor } from '@/app/route-meta'
import { useSession } from '@/features/auth/session'
import { useRoleMode, type RoleMode } from '@/features/switch-role/model'
import { cn } from '@/shared/lib/cn'
import { UnreadBadge } from '@/shared/ui/UnreadBadge'
import { BottomNav } from './BottomNav'
import { Header } from './Header'
import { NavIcon } from './NavIcon'
import { navItems, type NavItem } from './nav-items'

const DESKTOP_QUERY = '(min-width: 1024px)'
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

/**
 * `matchMedia` is missing in jsdom, so detection falls back to the narrow
 * layout. That keeps component tests deterministic and matches mobile-first.
 */
function subscribeToViewport(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {}
  const query = window.matchMedia(DESKTOP_QUERY)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

function getIsDesktop(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia(DESKTOP_QUERY).matches
}

function useIsDesktop(): boolean {
  return useSyncExternalStore(subscribeToViewport, getIsDesktop, () => false)
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia(REDUCED_MOTION_QUERY).matches
}

const tabClasses = ({ isActive }: { isActive: boolean }): string =>
  cn(
    'inline-flex min-h-11 items-center gap-2 border-b-2 px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-leaf-500',
    isActive
      ? 'border-moss-600 font-semibold text-moss-600'
      : 'border-transparent text-muted-strong hover:text-moss-600',
  )

function DesktopNavLink({ item, unreadCount }: { item: NavItem; unreadCount: number }) {
  return (
    <NavLink to={item.to} end={item.end} className={tabClasses}>
      <NavIcon name={item.icon} />
      <span>{item.label}</span>
      {item.to === '/chats' ? <UnreadBadge count={unreadCount} /> : null}
    </NavLink>
  )
}

/** Inline tab row shown from 1024 px upwards. */
function DesktopNav({
  mode,
  isAdmin,
  unreadCount = 0,
}: {
  mode: RoleMode
  isAdmin: boolean
  unreadCount?: number
}) {
  const items = navItems(mode, isAdmin)

  return (
    <nav
      role="navigation"
      aria-label="Основная навигация"
      className="border-b border-line bg-card"
    >
      <ul className="mx-auto flex w-full max-w-6xl items-stretch gap-1 px-4">
        {items.map((item, index) => (
          <Fragment key={item.to}>
            {item.section === 'admin' && items[index - 1]?.section !== 'admin' && (
              <li aria-hidden="true" className="my-2 w-px shrink-0 bg-line" />
            )}
            <li className="min-w-0">
              <DesktopNavLink item={item} unreadCount={unreadCount} />
            </li>
          </Fragment>
        ))}
      </ul>
    </nav>
  )
}

/**
 * Authenticated application frame: skip link, header, exactly one navigation
 * variant and the routed page. The mobile variant is fixed to the bottom, so
 * the content keeps 64 px of clearance, or 128 px for administrators whose
 * navigation adds a second admin row, plus the safe-area inset.
 */
export function AppShell() {
  const [mode] = useRoleMode()
  const isDesktop = useIsDesktop()
  const { pathname } = useLocation()
  const status = useSession((state) => state.status)
  const user = useSession((state) => state.user)
  const isAdmin = user?.is_admin ?? false

  const mainRef = useRef<HTMLElement | null>(null)
  const firstRoute = useRef(true)

  // One shared unread counter feeds both navigation variants (ruling P37).
  const unread = useQuery({
    queryKey: qk.chats.unread(),
    queryFn: fetchUnreadCount,
    refetchInterval: 60_000,
    staleTime: 30_000,
    enabled: status === 'authenticated',
  })
  const unreadCount = unread.data ?? 0

  // Centralised titles for routes that do not set their own (audit P2).
  useEffect(() => {
    const title = routeTitleFor(pathname)
    if (title) document.title = title
  }, [pathname])

  // On a client-side route change move focus to the main landmark and reset
  // the scroll position, matching what a full page load does. Reduced motion
  // switches the scroll animation off.
  useEffect(() => {
    if (firstRoute.current) {
      firstRoute.current = false
      return
    }
    mainRef.current?.focus({ preventScroll: true })
    if (typeof window.scrollTo !== 'function') return
    const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth'
    try {
      window.scrollTo({ top: 0, left: 0, behavior })
    } catch {
      window.scrollTo(0, 0)
    }
  }, [pathname])

  // The toast host lives outside the shell, so it reads the number of mobile
  // navigation rows from a root CSS variable to clear a two-row admin nav.
  useEffect(() => {
    const root = document.documentElement
    root.style.setProperty('--shell-nav-rows', isDesktop ? '1' : isAdmin ? '2' : '1')
    return () => {
      root.style.removeProperty('--shell-nav-rows')
    }
  }, [isAdmin, isDesktop])

  return (
    <div className="flex min-h-dvh min-w-0 flex-col overflow-x-clip bg-surface">
      <a
        href="#main"
        className="sr-only rounded-xl bg-card px-4 py-3 text-sm font-semibold text-moss-600 shadow-lg focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[var(--z-skip-link)] focus:outline-none focus:ring-2 focus:ring-leaf-500"
      >
        Перейти к содержимому
      </a>

      <Header />

      {isDesktop ? (
        <DesktopNav mode={mode} isAdmin={isAdmin} unreadCount={unreadCount} />
      ) : null}

      <main
        id="main"
        ref={mainRef}
        tabIndex={-1}
        className={cn(
          'mx-auto w-full min-w-0 max-w-6xl flex-1 pt-6 focus:outline-none',
          'pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))]',
          isDesktop
            ? 'pb-10'
            : isAdmin
              ? 'pb-[calc(8rem+env(safe-area-inset-bottom))]'
              : 'pb-[calc(4rem+env(safe-area-inset-bottom))]',
        )}
      >
        <Outlet />
      </main>

      {isDesktop ? null : (
        <BottomNav mode={mode} isAdmin={isAdmin} unreadCount={unreadCount} />
      )}
    </div>
  )
}
