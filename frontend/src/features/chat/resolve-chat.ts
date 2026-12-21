import { useQuery } from '@tanstack/react-query'
import { fetchChats } from '@/api/chats'
import { qk } from '@/api/queryKeys'
import type { Chat } from '@/api/types'

/** Destination when the order has no active chat or the lookup failed. */
export const CHATS_FALLBACK_PATH = '/chats'

/**
 * The chat that belongs to `orderId`, if the current user has one. Chats are
 * created together with a proposal and stay bound to the order, so the first
 * match is the conversation about that order.
 */
export function findChatByOrderId(chats: readonly Chat[], orderId: number): Chat | null {
  return chats.find((chat) => chat.order_id === orderId) ?? null
}

/** `/chats/:id` for the order, or the chats list when no active chat exists. */
export function resolveChatPathForOrder(chats: readonly Chat[], orderId: number): string {
  const chat = findChatByOrderId(chats, orderId)
  return chat ? `/chats/${chat.id}` : CHATS_FALLBACK_PATH
}

/**
 * Loads `GET /chats/my` and resolves the concrete chat path. Network and
 * server errors degrade to the chats list instead of blocking navigation.
 */
export async function resolveChatPath(orderId: number): Promise<string> {
  try {
    return resolveChatPathForOrder(await fetchChats(), orderId)
  } catch {
    return CHATS_FALLBACK_PATH
  }
}

/**
 * Cached chat path for an order, shared with the chats page through
 * `qk.chats.list()`. Returns `null` while disabled or loading, so callers can
 * render a `/chats` fallback link until the concrete chat is known.
 */
export function useOrderChatPath(orderId: number, enabled = true): string | null {
  const query = useQuery({
    queryKey: qk.chats.list(),
    queryFn: fetchChats,
    enabled,
    staleTime: 30_000,
  })

  if (!enabled || !query.data) return null
  return resolveChatPathForOrder(query.data, orderId)
}
