import { http, HttpResponse } from 'msw'
import { server } from '@/test/msw'
import { apiRequest } from './client'
import { setAccessToken } from './token'
import { onSessionExpired } from './refresh'

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  setAccessToken(null)
  localStorage.clear()
})
afterAll(() => server.close())

test('sends bearer token', async () => {
  setAccessToken('access-1')
  let seen: string | null = null
  server.use(
    http.get('/api/v1/orders/1', ({ request }) => {
      seen = request.headers.get('Authorization')
      return HttpResponse.json({ id: 1 })
    }),
  )

  const { data } = await apiRequest<{ id: number }>('/orders/1')

  expect(seen).toBe('Bearer access-1')
  expect(data.id).toBe(1)
})

test('refreshes once for concurrent 401 responses and retries', async () => {
  setAccessToken('expired')
  let refreshCalls = 0
  server.use(
    http.get('/api/v1/orders/1', ({ request }) =>
      request.headers.get('Authorization') === 'Bearer fresh'
        ? HttpResponse.json({ id: 1 })
        : HttpResponse.json({ detail: 'expired' }, { status: 401 }),
    ),
    http.get('/api/v1/orders/2', ({ request }) =>
      request.headers.get('Authorization') === 'Bearer fresh'
        ? HttpResponse.json({ id: 2 })
        : HttpResponse.json({ detail: 'expired' }, { status: 401 }),
    ),
    http.post('/api/v1/users/refresh', () => {
      refreshCalls += 1
      return HttpResponse.json({
        access_token: 'fresh',
        token_type: 'bearer',
        user: { id: 1 },
      })
    }),
  )

  const [first, second] = await Promise.all([
    apiRequest('/orders/1'),
    apiRequest('/orders/2'),
  ])

  expect(refreshCalls).toBe(1)
  expect(first.data).toEqual({ id: 1 })
  expect(second.data).toEqual({ id: 2 })
})

test('refreshes with the HttpOnly cookie rather than a request body', async () => {
  setAccessToken('expired')
  let body: string | null = null
  let contentType: string | null = null
  server.use(
    http.get('/api/v1/orders/1', ({ request }) =>
      request.headers.get('Authorization') === 'Bearer fresh'
        ? HttpResponse.json({ id: 1 })
        : HttpResponse.json({ detail: 'expired' }, { status: 401 }),
    ),
    http.post('/api/v1/users/refresh', async ({ request }) => {
      body = await request.text()
      contentType = request.headers.get('Content-Type')
      return HttpResponse.json({
        access_token: 'fresh',
        token_type: 'bearer',
        user: { id: 1 },
      })
    }),
  )

  await apiRequest('/orders/1')

  expect(body).toBe('')
  expect(contentType).toBeNull()
})

test('emits session expired when refresh fails', async () => {
  setAccessToken('expired')
  const onExpired = vi.fn()
  const unsubscribe = onSessionExpired(onExpired)
  server.use(
    http.get('/api/v1/orders/1', () =>
      HttpResponse.json({ detail: 'expired' }, { status: 401 }),
    ),
    http.post('/api/v1/users/refresh', () =>
      HttpResponse.json({ detail: 'revoked' }, { status: 401 }),
    ),
  )

  await expect(apiRequest('/orders/1')).rejects.toMatchObject({ status: 401 })

  expect(onExpired).toHaveBeenCalledTimes(1)
  unsubscribe()
})

test('performs refresh inside a cross-tab lock', async () => {
  setAccessToken('expired')
  const request = vi.fn((_name: string, cb: () => Promise<unknown>) => cb())
  Object.defineProperty(navigator, 'locks', {
    value: { request },
    configurable: true,
  })
  server.use(
    http.get('/api/v1/orders/1', ({ request: req }) =>
      req.headers.get('Authorization') === 'Bearer fresh'
        ? HttpResponse.json({ id: 1 })
        : HttpResponse.json({ detail: 'expired' }, { status: 401 }),
    ),
    http.post('/api/v1/users/refresh', () =>
      HttpResponse.json({
        access_token: 'fresh',
        token_type: 'bearer',
        user: { id: 1 },
      }),
    ),
  )

  await apiRequest('/orders/1')

  expect(request).toHaveBeenCalledWith('gisorders-refresh', expect.any(Function))
})

test('does not refresh or expire on a failed login', async () => {
  const onExpired = vi.fn()
  const unsubscribe = onSessionExpired(onExpired)
  let refreshCalls = 0
  server.use(
    http.post('/api/v1/users/login/json', () =>
      HttpResponse.json(
        { detail: 'Неверный email или пароль', error_code: 'invalid_credentials' },
        { status: 401 },
      ),
    ),
    http.post('/api/v1/users/refresh', () => {
      refreshCalls += 1
      return HttpResponse.json({}, { status: 500 })
    }),
  )

  await expect(
    apiRequest('/users/login/json', { method: 'POST' }),
  ).rejects.toMatchObject({ status: 401, code: 'invalid_credentials' })

  expect(refreshCalls).toBe(0)
  expect(onExpired).not.toHaveBeenCalled()
  unsubscribe()
})

test('attempts a cookie refresh on a protected 401', async () => {
  let refreshCalls = 0
  const onExpired = vi.fn()
  const unsubscribe = onSessionExpired(onExpired)
  server.use(
    http.get('/api/v1/orders/1', () =>
      HttpResponse.json(
        { detail: 'Требуется авторизация', error_code: 'token_missing' },
        { status: 401 },
      ),
    ),
    http.post('/api/v1/users/refresh', () => {
      refreshCalls += 1
      return HttpResponse.json(
        { detail: 'Нет сессии', error_code: 'refresh_token_missing' },
        { status: 401 },
      )
    }),
  )

  await expect(apiRequest('/orders/1')).rejects.toMatchObject({ status: 401 })

  expect(refreshCalls).toBe(1)
  expect(onExpired).toHaveBeenCalledTimes(1)
  unsubscribe()
})

test('keeps the session when refresh fails transiently', async () => {
  setAccessToken('expired')
  const onExpired = vi.fn()
  const unsubscribe = onSessionExpired(onExpired)
  server.use(
    http.get('/api/v1/orders/1', () =>
      HttpResponse.json({ detail: 'expired', error_code: 'token_expired' }, { status: 401 }),
    ),
    http.post('/api/v1/users/refresh', () => HttpResponse.error()),
  )

  await expect(apiRequest('/orders/1')).rejects.toThrow()

  expect(onExpired).not.toHaveBeenCalled()
  unsubscribe()
})

test('parses X-Total-Count when present', async () => {
  server.use(
    http.get('/api/v1/orders/available', () =>
      HttpResponse.json([{ id: 1 }], { headers: { 'X-Total-Count': '42' } }),
    ),
  )

  const result = await apiRequest('/orders/available')

  expect(result.total).toBe(42)
})
