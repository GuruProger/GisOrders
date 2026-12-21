import { http, HttpResponse } from 'msw'
import { server } from '@/test/msw'

const user = {
  id: 1,
  email: 'a@b.c',
  username: 'anna',
  phone_number: null,
  is_admin: false,
  is_active: true,
}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  server.resetHandlers()
  localStorage.clear()
  vi.resetModules()
})
afterAll(() => server.close())

test('restores the session from the HttpOnly cookie', async () => {
  let refreshCalls = 0
  let meCalls = 0
  server.use(
    http.post('/api/v1/users/refresh', () => {
      refreshCalls += 1
      return HttpResponse.json({
        access_token: 'fresh-access',
        token_type: 'bearer',
        user,
      })
    }),
    http.get('/api/v1/users/me', () => {
      meCalls += 1
      return HttpResponse.json(user)
    }),
  )

  const { bootstrap, useSession } = await import('./session')
  await bootstrap()
  const { getAccessToken } = await import('@/api/token')

  expect(refreshCalls).toBe(1)
  expect(meCalls).toBe(1)
  expect(useSession.getState().status).toBe('authenticated')
  expect(useSession.getState().user).toEqual(user)
  expect(getAccessToken()).toBe('fresh-access')
})

test('drops a legacy localStorage refresh token on bootstrap', async () => {
  localStorage.setItem('gisorders.refresh', 'legacy-token')

  server.use(
    http.post('/api/v1/users/refresh', () =>
      HttpResponse.json(
        { detail: 'Нет сессии', error_code: 'refresh_token_missing' },
        { status: 401 },
      ),
    ),
  )

  const { bootstrap } = await import('./session')
  await bootstrap()

  expect(localStorage.getItem('gisorders.refresh')).toBeNull()
})

test('falls back to anonymous when refresh is rejected', async () => {
  server.use(
    http.post('/api/v1/users/refresh', () =>
      HttpResponse.json(
        { detail: 'Токен недействителен', error_code: 'refresh_token_invalid' },
        { status: 401 },
      ),
    ),
  )

  const { bootstrap, useSession } = await import('./session')
  await bootstrap()
  const { getAccessToken } = await import('@/api/token')

  expect(useSession.getState().status).toBe('anonymous')
  expect(useSession.getState().user).toBeNull()
  expect(getAccessToken()).toBeNull()
})

test('keeps the session recoverable when refresh fails transiently', async () => {
  vi.useFakeTimers()
  server.use(http.post('/api/v1/users/refresh', () => HttpResponse.error()))

  const { bootstrap, useSession } = await import('./session')
  await bootstrap()

  expect(useSession.getState().status).toBe('authenticated')
  expect(useSession.getState().user).toBeNull()

  // Stop the scheduled background retry so it does not leak into other tests.
  useSession.getState().clear()
})

test('keeps tokens when /users/me fails with a server error', async () => {
  vi.useFakeTimers()
  server.use(
    http.post('/api/v1/users/refresh', () =>
      HttpResponse.json({
        access_token: 'fresh-access',
        token_type: 'bearer',
        user,
      }),
    ),
    http.get('/api/v1/users/me', () =>
      HttpResponse.json(
        { detail: 'Сервис временно недоступен', error_code: 'service_unavailable' },
        { status: 503 },
      ),
    ),
  )

  const { bootstrap, useSession } = await import('./session')
  await bootstrap()
  const { getAccessToken } = await import('@/api/token')

  expect(useSession.getState().status).toBe('authenticated')
  expect(useSession.getState().user).toBeNull()
  expect(getAccessToken()).toBe('fresh-access')

  useSession.getState().clear()
})

test('becomes anonymous when the cookie refresh is rejected', async () => {
  let refreshCalls = 0
  server.use(
    http.post('/api/v1/users/refresh', () => {
      refreshCalls += 1
      return HttpResponse.json(
        { detail: 'Нет сессии', error_code: 'refresh_token_missing' },
        { status: 401 },
      )
    }),
  )

  const { bootstrap, useSession } = await import('./session')
  await bootstrap()

  expect(refreshCalls).toBe(1)
  expect(useSession.getState().status).toBe('anonymous')
  expect(useSession.getState().user).toBeNull()
})

test('clears the queued chat messages when the session is cleared or expired', async () => {
  const { useSession } = await import('./session')
  const pending = await import('@/features/chat/pending')
  const { expireSession } = await import('@/api/refresh')

  const queued = {
    id: -1,
    chat_id: 1,
    sender_id: user.id,
    text: 'Черновик',
    is_read: false,
    created_at: new Date().toISOString(),
  }

  pending.setPendingMessage(1, queued)
  useSession.getState().clear()
  expect(pending.getPendingMessage(1)).toBeNull()

  pending.setPendingMessage(1, queued)
  expireSession()
  expect(pending.getPendingMessage(1)).toBeNull()
})

test('retries restoring the profile after a transient failure and fills the user', async () => {
  vi.useFakeTimers()
  let meCalls = 0
  server.use(
    http.post('/api/v1/users/refresh', () =>
      HttpResponse.json({ access_token: 'fresh', token_type: 'bearer', user }),
    ),
    http.get('/api/v1/users/me', () => {
      meCalls += 1
      return meCalls === 1 ? HttpResponse.error() : HttpResponse.json(user)
    }),
  )

  const { bootstrap, useSession } = await import('./session')
  await bootstrap()

  expect(useSession.getState().status).toBe('authenticated')
  expect(useSession.getState().user).toBeNull()
  expect(meCalls).toBe(1)

  await vi.advanceTimersByTimeAsync(1_000)

  expect(meCalls).toBe(2)
  expect(useSession.getState().status).toBe('authenticated')
  expect(useSession.getState().user).toEqual(user)

  // The restored profile stops the retry loop: no further requests follow.
  await vi.advanceTimersByTimeAsync(60_000)
  expect(meCalls).toBe(2)
})

test('retries immediately on the online event without duplicating the request', async () => {
  vi.useFakeTimers()
  let meCalls = 0
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  server.use(
    http.post('/api/v1/users/refresh', () =>
      HttpResponse.json({ access_token: 'fresh', token_type: 'bearer', user }),
    ),
    http.get('/api/v1/users/me', async () => {
      meCalls += 1
      if (meCalls === 1) return HttpResponse.error()
      await gate
      return HttpResponse.json(user)
    }),
  )

  const { bootstrap, useSession } = await import('./session')
  await bootstrap()
  expect(useSession.getState().user).toBeNull()

  // Two online events while the restore is in flight stay single-flight.
  window.dispatchEvent(new Event('online'))
  window.dispatchEvent(new Event('online'))
  await vi.advanceTimersByTimeAsync(0)
  expect(meCalls).toBe(2)

  release()
  await vi.advanceTimersByTimeAsync(0)
  expect(useSession.getState().user).toEqual(user)
  expect(meCalls).toBe(2)
})

test('stops retrying when the session is cleared', async () => {
  vi.useFakeTimers()
  let meCalls = 0
  server.use(
    http.post('/api/v1/users/refresh', () =>
      HttpResponse.json({ access_token: 'fresh', token_type: 'bearer', user }),
    ),
    http.get('/api/v1/users/me', () => {
      meCalls += 1
      return HttpResponse.error()
    }),
  )

  const { bootstrap, useSession } = await import('./session')
  await bootstrap()
  expect(meCalls).toBe(1)

  useSession.getState().clear()
  await vi.advanceTimersByTimeAsync(60_000)

  expect(meCalls).toBe(1)
  expect(useSession.getState().status).toBe('anonymous')
  expect(useSession.getState().user).toBeNull()
})

test('ignores a stale profile response after a new login', async () => {
  vi.useFakeTimers()
  const otherUser = { ...user, id: 2, email: 'b@c.d', username: 'boris' }
  let meCalls = 0
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  server.use(
    http.post('/api/v1/users/refresh', () =>
      HttpResponse.json({ access_token: 'fresh', token_type: 'bearer', user }),
    ),
    http.get('/api/v1/users/me', async () => {
      meCalls += 1
      if (meCalls === 1) return HttpResponse.error()
      await gate
      return HttpResponse.json(user)
    }),
  )

  const { bootstrap, useSession } = await import('./session')
  await bootstrap()

  // The retry starts, then the user signs in as someone else before it settles.
  await vi.advanceTimersByTimeAsync(1_000)
  expect(meCalls).toBe(2)
  useSession.getState().setSession({ access_token: 'next', token_type: 'bearer', user: otherUser })

  release()
  await vi.advanceTimersByTimeAsync(0)

  expect(useSession.getState().user).toEqual(otherUser)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(meCalls).toBe(2)
})

test('stops retrying and signs out on an authentication error', async () => {
  vi.useFakeTimers()
  let refreshCalls = 0
  let meCalls = 0
  server.use(
    http.post('/api/v1/users/refresh', () => {
      refreshCalls += 1
      if (refreshCalls === 1) {
        return HttpResponse.json({ access_token: 'fresh', token_type: 'bearer', user })
      }
      return HttpResponse.json(
        { detail: 'Токен недействителен', error_code: 'refresh_token_invalid' },
        { status: 401 },
      )
    }),
    http.get('/api/v1/users/me', () => {
      meCalls += 1
      if (meCalls === 1) return HttpResponse.error()
      return HttpResponse.json({ detail: 'Не авторизован' }, { status: 401 })
    }),
  )

  const { bootstrap, useSession } = await import('./session')
  await bootstrap()
  expect(useSession.getState().status).toBe('authenticated')

  await vi.advanceTimersByTimeAsync(1_000)

  expect(meCalls).toBe(2)
  expect(useSession.getState().status).toBe('anonymous')
  expect(useSession.getState().user).toBeNull()

  await vi.advanceTimersByTimeAsync(60_000)
  expect(meCalls).toBe(2)
})

test('does not loop after the retry budget is exhausted', async () => {
  vi.useFakeTimers()
  let meCalls = 0
  server.use(
    http.post('/api/v1/users/refresh', () =>
      HttpResponse.json({ access_token: 'fresh', token_type: 'bearer', user }),
    ),
    http.get('/api/v1/users/me', () => {
      meCalls += 1
      return HttpResponse.error()
    }),
  )

  const { bootstrap, useSession } = await import('./session')
  await bootstrap()

  // 1s, 3s, 10s backoff: three retries after the initial failure, then stop.
  await vi.advanceTimersByTimeAsync(1_000)
  await vi.advanceTimersByTimeAsync(3_000)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(meCalls).toBe(4)

  await vi.advanceTimersByTimeAsync(120_000)
  window.dispatchEvent(new Event('online'))
  await vi.advanceTimersByTimeAsync(120_000)
  expect(meCalls).toBe(4)
  expect(useSession.getState().status).toBe('authenticated')
  expect(useSession.getState().user).toBeNull()
})
