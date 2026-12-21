import type { RoleMode } from '@/features/switch-role/model'

export type NavIconName =
  | 'list'
  | 'briefcase'
  | 'send'
  | 'chat'
  | 'user'
  | 'dashboard'
  | 'users'
  | 'orders'
  | 'audit'

export interface NavItem {
  to: string
  label: string
  icon: NavIconName
  /**
   * Only highlight on an exact path match. The feed and the admin dashboard
   * are section roots, so without `end` they would also light up on every
   * nested route (audit item P2: double-active admin tabs).
   */
  end?: boolean
  /** Admin links are grouped apart from the five primary destinations. */
  section?: 'admin'
}

const adminItems: NavItem[] = [
  { to: '/admin', label: 'Дашборд', icon: 'dashboard', end: true, section: 'admin' },
  { to: '/admin/users', label: 'Пользователи', icon: 'users', section: 'admin' },
  { to: '/admin/orders', label: 'Заказы', icon: 'orders', section: 'admin' },
  { to: '/admin/audit', label: 'Журнал', icon: 'audit', section: 'admin' },
]

/**
 * The five primary destinations. Executors see the same routes with wording
 * that matches their side of the marketplace. Administrators additionally see
 * the admin section with dashboard, user, order and audit management.
 */
export function navItems(mode: RoleMode, isAdmin = false): NavItem[] {
  const isExecutor = mode === 'executor'

  const items: NavItem[] = [
    { to: '/', label: 'Лента', icon: 'list', end: true },
    { to: '/my/orders', label: isExecutor ? 'Мои работы' : 'Мои заказы', icon: 'briefcase' },
    { to: '/my/proposals', label: 'Отклики', icon: 'send' },
    { to: '/chats', label: 'Чаты', icon: 'chat' },
    { to: '/profile', label: 'Профиль', icon: 'user' },
  ]

  if (isAdmin) {
    items.push(...adminItems)
  }

  return items
}
