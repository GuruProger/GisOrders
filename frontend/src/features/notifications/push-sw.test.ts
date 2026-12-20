import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, test, vi } from 'vitest'

interface PushPayload {
  json?: () => unknown
  text?: () => string
}

interface PushEvent {
  data?: PushPayload
  waitUntil(promise: Promise<unknown>): void
}

interface ClickEvent {
  notification: { close(): void; data?: { url?: string } }
  waitUntil(promise: Promise<unknown>): void
}

interface ClickNotification {
  close(): void
  data?: { url?: string }
}

function loadWorker() {
  const listeners = new Map<string, Array<(event: unknown) => void>>()
  const notifications: Array<{ title: string; options: Record<string, unknown> }> = []
  const clients = {
    matchAll: vi.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
    openWindow: vi.fn().mockResolvedValue(undefined),
  }
  const showNotification = vi.fn(
    async (title: string, options: Record<string, unknown>) => {
      notifications.push({ title, options })
    },
  )
  const selfMock = {
    location: { origin: 'https://app.example' },
    addEventListener(type: string, listener: (event: unknown) => void) {
      const current = listeners.get(type) ?? []
      current.push(listener)
      listeners.set(type, current)
    },
    registration: { showNotification },
    clients,
  }

  const code = readFileSync(resolve(process.cwd(), 'public/push-sw.js'), 'utf8')
  new Function('self', code)(selfMock)

  return { listeners, notifications, clients, showNotification }
}

function dispatchPush(worker: ReturnType<typeof loadWorker>, data?: PushPayload): Promise<unknown> {
  let waited: Promise<unknown> = Promise.resolve()
  const event: PushEvent = {
    data,
    waitUntil(promise) {
      waited = promise
    },
  }
  for (const listener of worker.listeners.get('push') ?? []) listener(event)
  return waited
}

function dispatchClick(
  worker: ReturnType<typeof loadWorker>,
  notification: ClickNotification,
): Promise<unknown> {
  let waited: Promise<unknown> = Promise.resolve()
  const clientEvent: ClickEvent = {
    notification,
    waitUntil(promise) {
      waited = promise
    },
  }
  for (const listener of worker.listeners.get('notificationclick') ?? []) listener(clientEvent)
  return waited
}

describe('push-sw.js', () => {
  test('shows a notification for a JSON payload and keeps data.url', async () => {
    const worker = loadWorker()
    const waited = dispatchPush(worker, {
      json: () => ({
        title: 'Новый заказ',
        body: 'Рядом с вами',
        tag: 'order-42',
        data: { url: '/orders/42?tab=chat' },
      }),
    })

    await waited
    expect(worker.notifications).toHaveLength(1)
    expect(worker.notifications[0]).toMatchObject({
      title: 'Новый заказ',
      options: {
        body: 'Рядом с вами',
        tag: 'order-42',
        data: { url: '/orders/42?tab=chat' },
      },
    })
  })

  test('falls back to text when the push payload is not JSON', async () => {
    const worker = loadWorker()
    const waited = dispatchPush(worker, {
      json: () => {
        throw new SyntaxError('Unexpected token')
      },
      text: () => 'Просто текст',
    })

    await expect(waited).resolves.toBeUndefined()
    expect(worker.notifications).toHaveLength(1)
    expect(worker.notifications[0]).toMatchObject({
      title: 'GisOrders',
      options: { body: 'Просто текст' },
    })
  })

  test('still shows a notification when the payload cannot be read at all', async () => {
    const worker = loadWorker()
    const waited = dispatchPush(worker, {
      json: () => {
        throw new Error('bad json')
      },
      text: () => {
        throw new Error('bad text')
      },
    })

    await expect(waited).resolves.toBeUndefined()
    expect(worker.notifications).toHaveLength(1)
    expect(worker.notifications[0]).toMatchObject({ title: 'GisOrders' })
  })

  test('notificationclick focuses and navigates an existing same-origin client', async () => {
    const worker = loadWorker()
    const client = {
      url: 'https://app.example/feed',
      focus: vi.fn().mockResolvedValue(undefined),
      navigate: vi.fn().mockResolvedValue(undefined),
    }
    worker.clients.matchAll.mockResolvedValue([client])
    const close = vi.fn()

    await dispatchClick(worker, {
      close,
      data: { url: '/orders/7?tab=chat#messages' },
    })

    expect(close).toHaveBeenCalledTimes(1)
    expect(client.focus).toHaveBeenCalledTimes(1)
    expect(client.navigate).toHaveBeenCalledWith('/orders/7?tab=chat#messages')
    expect(worker.clients.openWindow).not.toHaveBeenCalled()
  })

  test('notificationclick opens a new window when no client is open', async () => {
    const worker = loadWorker()
    worker.clients.matchAll.mockResolvedValue([])

    await dispatchClick(worker, {
      close: vi.fn(),
      data: { url: '/orders/7?tab=chat#messages' },
    })

    expect(worker.clients.openWindow).toHaveBeenCalledWith('/orders/7?tab=chat#messages')
  })

  test('notificationclick opens a cross-origin URL without touching app clients', async () => {
    const worker = loadWorker()
    const client = {
      url: 'https://app.example/feed',
      focus: vi.fn().mockResolvedValue(undefined),
      navigate: vi.fn().mockResolvedValue(undefined),
    }
    worker.clients.matchAll.mockResolvedValue([client])

    await dispatchClick(worker, {
      close: vi.fn(),
      data: { url: 'https://example.org/orders/7?tab=chat#messages' },
    })

    expect(worker.clients.openWindow).toHaveBeenCalledWith(
      'https://example.org/orders/7?tab=chat#messages',
    )
    expect(worker.clients.matchAll).not.toHaveBeenCalled()
    expect(client.focus).not.toHaveBeenCalled()
    expect(client.navigate).not.toHaveBeenCalled()
  })
})
