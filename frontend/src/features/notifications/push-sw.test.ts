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

interface WorkerOptions {
  caches?: unknown
  fetch?: (input: unknown) => Promise<unknown>
  claim?: () => Promise<void>
  skipWaiting?: () => Promise<void>
}

function loadWorker(options: WorkerOptions = {}) {
  const listeners = new Map<string, Array<(event: unknown) => void>>()
  const notifications: Array<{ title: string; options: Record<string, unknown> }> = []
  const clients = {
    matchAll: vi.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
    openWindow: vi.fn().mockResolvedValue(undefined),
    ...(options.claim ? { claim: options.claim } : {}),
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
    ...(options.caches ? { caches: options.caches } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.skipWaiting ? { skipWaiting: options.skipWaiting } : {}),
  }

  const code = readFileSync(resolve(process.cwd(), 'public/push-sw.js'), 'utf8')
  new Function('self', code)(selfMock)

  return { listeners, notifications, clients, showNotification }
}

function dispatchLifecycle(worker: ReturnType<typeof loadWorker>, type: string): Promise<unknown> {
  let waited: Promise<unknown> = Promise.resolve()
  const event = {
    waitUntil(promise: Promise<unknown>) {
      waited = promise
    },
  }
  for (const listener of worker.listeners.get(type) ?? []) listener(event)
  return waited
}

interface FetchRequestStub {
  method: string
  url: string
  mode?: string
}

function dispatchFetch(
  worker: ReturnType<typeof loadWorker>,
  request: FetchRequestStub,
): Promise<unknown> | null {
  const state: { responded: Promise<unknown> | null } = { responded: null }
  const event = {
    request,
    respondWith(promise: Promise<unknown>) {
      state.responded = promise
    },
  }
  for (const listener of worker.listeners.get('fetch') ?? []) listener(event)
  return state.responded
}

function createCacheMock() {
  const cache = {
    addAll: vi.fn().mockResolvedValue(undefined),
    put: vi.fn().mockResolvedValue(undefined),
  }
  const caches = {
    open: vi.fn().mockResolvedValue(cache),
    match: vi.fn().mockResolvedValue(undefined),
  }
  return { cache, caches }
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

  test('install precaches the offline page and activates the new worker', async () => {
    const { cache, caches } = createCacheMock()
    const skipWaiting = vi.fn().mockResolvedValue(undefined)
    const worker = loadWorker({ caches, skipWaiting })

    await dispatchLifecycle(worker, 'install')

    expect(caches.open).toHaveBeenCalledWith('gisorders-shell-v1')
    expect(cache.addAll).toHaveBeenCalledWith(['/offline.html'])
    expect(skipWaiting).toHaveBeenCalledTimes(1)
  })

  test('activate claims open clients', async () => {
    const claim = vi.fn().mockResolvedValue(undefined)
    const worker = loadWorker({ claim })

    await dispatchLifecycle(worker, 'activate')

    expect(claim).toHaveBeenCalledTimes(1)
  })

  test('navigations are network-first and pass the online response through', async () => {
    const { caches } = createCacheMock()
    const online = { ok: true, body: 'online' }
    const fetchMock = vi.fn().mockResolvedValue(online)
    const worker = loadWorker({ caches, fetch: fetchMock })

    const responded = dispatchFetch(worker, {
      method: 'GET',
      url: 'https://app.example/feed',
      mode: 'navigate',
    })

    expect(responded).not.toBeNull()
    await expect(responded).resolves.toBe(online)
    expect(caches.match).not.toHaveBeenCalled()
  })

  test('offline navigation serves the cached offline page', async () => {
    const { caches } = createCacheMock()
    const offlinePage = { body: 'offline page' }
    caches.match.mockResolvedValue(offlinePage)
    const worker = loadWorker({
      caches,
      fetch: vi.fn().mockRejectedValue(new Error('offline')),
    })

    const responded = dispatchFetch(worker, {
      method: 'GET',
      url: 'https://app.example/orders/7',
      mode: 'navigate',
    })

    await expect(responded).resolves.toBe(offlinePage)
    expect(caches.match).toHaveBeenCalledWith('/offline.html')
  })

  test('offline navigation without a cache entry returns a Russian fallback page', async () => {
    const { caches } = createCacheMock()
    const worker = loadWorker({
      caches,
      fetch: vi.fn().mockRejectedValue(new Error('offline')),
    })

    const responded = dispatchFetch(worker, {
      method: 'GET',
      url: 'https://app.example/',
      mode: 'navigate',
    })

    const response = (await responded) as Response
    expect(response.status).toBe(503)
    expect(await response.text()).toContain('Нет подключения')
  })

  test('API, upload and non-GET requests are never intercepted', () => {
    const { caches } = createCacheMock()
    const worker = loadWorker({ caches, fetch: vi.fn() })

    expect(
      dispatchFetch(worker, {
        method: 'GET',
        url: 'https://app.example/api/v1/orders',
        mode: 'cors',
      }),
    ).toBeNull()
    expect(
      dispatchFetch(worker, {
        method: 'POST',
        url: 'https://app.example/offline.html',
        mode: 'navigate',
      }),
    ).toBeNull()
    expect(
      dispatchFetch(worker, {
        method: 'GET',
        url: 'https://cdn.example/icon.png',
        mode: 'no-cors',
      }),
    ).toBeNull()
  })

  test('static assets are served from cache and refreshed in the background', async () => {
    const { cache, caches } = createCacheMock()
    const cachedAsset = { body: 'cached' }
    const freshAsset = { ok: true, clone: () => ({ body: 'fresh' }) }
    caches.match.mockResolvedValue(cachedAsset)
    const fetchMock = vi.fn().mockResolvedValue(freshAsset)
    const worker = loadWorker({ caches, fetch: fetchMock })

    const responded = dispatchFetch(worker, {
      method: 'GET',
      url: 'https://app.example/assets/index.js',
      mode: 'cors',
    })

    await expect(responded).resolves.toBe(cachedAsset)
    await vi.waitFor(() => expect(cache.put).toHaveBeenCalledTimes(1))
  })
})
