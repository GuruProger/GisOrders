import type { RoleMode } from '@/features/switch-role/model'

export type NavIconName = 'list' | 'briefcase' | 'send' | 'chat' | 'user' | 'shield'

export interface NavItem {
  to: string
  label: string
  icon: NavIconName
}

const adminItems: NavItem[] = [
  { to: '/admin', label: 'Дашборд', icon: 'shield' },
  { to: '/admin/users', label: 'Пользователи', icon: 'shield' },
  { to: '/admin/orders', label: 'Заказы', icon: 'shield' },
]

/**
 * The five primary destinations. Executors see the same routes with wording
 * that matches their side of the marketplace. Administrators additionally see
 * the admin section with user and order management.
 */
export function navItems(mode: RoleMode, isAdmin = false): NavItem[] {
  const isExecutor = mode === 'executor'

  const items: NavItem[] = [
    { to: '/', label: 'Лента', icon: 'list' },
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
