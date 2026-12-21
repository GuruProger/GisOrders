import { http, HttpResponse } from 'msw'
import type { Chat } from '@/api/types'
import { server } from '@/test/msw'
import {
  CHATS_FALLBACK_PATH,
  findChatByOrderId,
  resolveChatPath,
  resolveChatPathForOrder,
} from './resolve-chat'

function chat(id: number, orderId: number): Chat {
  return {
    id,
    order_id: orderId,
    customer_id: 1,
    executor_id: 2,
    proposal_id: null,
    is_active: true,
    created_at: '2026-10-31T12:00:00Z',
    updated_at: '2026-10-31T12:00:00Z',
    last_message: null,
    unread_count: 0,
  }
}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))

afterEach(() => server.resetHandlers())

afterAll(() => server.close())

test('finds the chat bound to the order', () => {
  const chats = [chat(10, 1), chat(11, 2)]

  expect(findChatByOrderId(chats, 2)?.id).toBe(11)
  expect(findChatByOrderId(chats, 3)).toBeNull()
})

test('resolves the concrete chat path and falls back to the chats list', () => {
  const chats = [chat(10, 1), chat(11, 2)]

  expect(resolveChatPathForOrder(chats, 2)).toBe('/chats/11')
  expect(resolveChatPathForOrder(chats, 3)).toBe(CHATS_FALLBACK_PATH)
})

test('resolveChatPath loads active chats and picks the order chat', async () => {
  server.use(
    http.get('/api/v1/chats/my', () => HttpResponse.json([chat(10, 1), chat(11, 2)])),
  )

  await expect(resolveChatPath(1)).resolves.toBe('/chats/10')
})

test('resolveChatPath falls back to the chats list when no chat exists', async () => {
  server.use(http.get('/api/v1/chats/my', () => HttpResponse.json([chat(10, 1)])))

  await expect(resolveChatPath(99)).resolves.toBe(CHATS_FALLBACK_PATH)
})

test('resolveChatPath falls back to the chats list on a server error', async () => {
  server.use(
    http.get('/api/v1/chats/my', () =>
      HttpResponse.json({ detail: 'Ошибка сервера' }, { status: 500 }),
    ),
  )

  await expect(resolveChatPath(1)).resolves.toBe(CHATS_FALLBACK_PATH)
})
