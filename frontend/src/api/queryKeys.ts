import type { AdminAuditFilters, FeedFilters, OrderStatus } from './types'
import type { AdminOrderFilters } from './orders'
import type { RoleMode } from '@/features/switch-role/model'
import type { UserListFilters } from './users'

/**
 * Single source of query keys for every screen. Keeping them in one factory
 * makes cross-feature invalidation (e.g. a new order refreshing the feed)
 * predictable.
 */
export const qk = {
  orders: {
    all: ['orders'] as const,
    // Режим работы входит в ключ поиска: смена «Заказчик/Исполнитель» меняет
    // выдачу /orders/available, поэтому кэш ленты и карты раздельный.
    available: (mode: RoleMode, filters: FeedFilters) =>
      ['orders', 'available', mode, filters] as const,
    /** Single-page shape used by the map; kept apart from the infinite feed. */
    map: (mode: RoleMode, filters: FeedFilters) => ['orders', 'map', mode, filters] as const,
    my: (status?: OrderStatus) => ['orders', 'my', status ?? 'all'] as const,
    detail: (id: number) => ['orders', 'detail', id] as const,
    admin: (filters?: AdminOrderFilters) => ['orders', 'admin', filters] as const,
  },
  proposals: {
    all: ['proposals'] as const,
    mine: () => ['proposals', 'mine'] as const,
    forOrder: (orderId: number) => ['proposals', 'order', orderId] as const,
  },
  chats: {
    all: ['chats'] as const,
    list: () => ['chats', 'list'] as const,
    detail: (id: number) => ['chats', 'detail', id] as const,
    unread: () => ['chats', 'unread'] as const,
  },
  users: {
    detail: (id: number) => ['users', 'detail', id] as const,
    list: (filters?: UserListFilters) => ['users', 'list', filters] as const,
    autoSearch: () => ['users', 'auto-search'] as const,
  },
  admin: {
    stats: () => ['admin', 'stats'] as const,
    audit: (filters?: AdminAuditFilters) => ['admin', 'audit', filters] as const,
  },
} as const
