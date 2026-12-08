import { http, HttpResponse } from 'msw'
import { server } from '@/test/msw'
import { onSessionExpired, refreshSession } from './refresh'

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  localStorage.clear()
})
afterAll(() => server.close())

test('refreshes from the HttpOnly cookie without a JSON body', async () => {
  let body: string | null = null
  let contentType: string | null = null
  server.use(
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

  const pair = await refreshSession()

  expect(pair.access_token).toBe('fresh')
  expect(body).toBe('')
  expect(contentType).toBeNull()
})

test('does not expire the session when the network is unavailable', async () => {
  const onExpired = vi.fn()
  const unsubscribe = onSessionExpired(onExpired)

  server.use(http.post('/api/v1/users/refresh', () => HttpResponse.error()))

  await expect(refreshSession()).rejects.toThrow()

  expect(onExpired).not.toHaveBeenCalled()
  unsubscribe()
})

test('does not expire the session on a 503 response', async () => {
  const onExpired = vi.fn()
  const unsubscribe = onSessionExpired(onExpired)

  server.use(
    http.post('/api/v1/users/refresh', () =>
      HttpResponse.json(
        { detail: 'Сервис временно недоступен', error_code: 'service_unavailable' },
        { status: 503 },
      ),
    ),
  )

  await expect(refreshSession()).rejects.toMatchObject({ status: 503 })

  expect(onExpired).not.toHaveBeenCalled()
  unsubscribe()
})

test('expires the session when refresh is rejected', async () => {
  const onExpired = vi.fn()
  const unsubscribe = onSessionExpired(onExpired)

  server.use(
    http.post('/api/v1/users/refresh', () =>
      HttpResponse.json(
        { detail: 'Недействительный refresh-токен', error_code: 'refresh_token_invalid' },
        { status: 401 },
      ),
    ),
  )

  await expect(refreshSession()).rejects.toMatchObject({ status: 401 })

  expect(onExpired).toHaveBeenCalledTimes(1)
  unsubscribe()
})
