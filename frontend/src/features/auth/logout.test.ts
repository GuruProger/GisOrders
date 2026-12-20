import { http, HttpResponse } from 'msw'
import { server } from '@/test/msw'
import { logout, unsubscribePush } from './api'
import { useSession } from './session'

const user = {
  id: 1,
  email: 'a@b.c',
  username: 'anna',
  phone_number: null,
  is_admin: false,
  is_active: true,
}

const ENDPOINT = 'https://push.example/e2e-executor'

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))

afterEach(() => {
  server.resetHandlers()
  useSession.getState().clear()
  localStorage.clear()
})

afterAll(() => server.close())

test('logout unsubscribes push with the token before clearing the session', async () => {
  const deletes: Array<{ endpoint: string | null; authorization: string | null }> = []
  server.use(
    http.post('/api/v1/users/logout', () => new HttpResponse(null, { status: 204 })),
    http.post('/api/v1/users/refresh', () =>
      HttpResponse.json(
        { detail: 'Нет сессии', error_code: 'refresh_token_missing' },
        { status: 401 },
      ),
    ),
    http.delete('/api/v1/users/push/subscribe', ({ request }) => {
      const url = new URL(request.url)
      const authorization = request.headers.get('Authorization')
      deletes.push({ endpoint: url.searchParams.get('endpoint'), authorization })
      if (!authorization) {
        return HttpResponse.json({ detail: 'Не авторизован' }, { status: 401 })
      }
      return new HttpResponse(null, { status: 204 })
    }),
  )

  useSession.getState().setSession({
    access_token: 'access-token',
    token_type: 'bearer',
    user,
  })
  useSession.getState().setPushSubscription({
    endpoint: ENDPOINT,
    p256dhKey: 'p256dh',
    authKey: 'auth',
    userAgent: 'test-agent',
  })

  await logout()

  expect(deletes).toEqual([
    { endpoint: ENDPOINT, authorization: 'Bearer access-token' },
  ])
  expect(useSession.getState().status).toBe('anonymous')
  expect(useSession.getState().user).toBeNull()
  expect(useSession.getState().pushSubscription).toBeNull()

  // A cleanup that runs after logout has no access token, so the backend
  // rejects it; the local session must stay cleared either way.
  await expect(unsubscribePush(ENDPOINT)).rejects.toBeTruthy()
  expect(deletes).toHaveLength(2)
  expect(deletes[1]).toEqual({ endpoint: ENDPOINT, authorization: null })
  expect(useSession.getState().status).toBe('anonymous')
  expect(useSession.getState().pushSubscription).toBeNull()
})

test('logout still clears the session when push cleanup fails', async () => {
  server.use(
    http.post('/api/v1/users/logout', () => new HttpResponse(null, { status: 204 })),
    http.delete('/api/v1/users/push/subscribe', () =>
      HttpResponse.json({ detail: 'Ошибка сервера' }, { status: 500 }),
    ),
  )

  useSession.getState().setSession({
    access_token: 'access-token',
    token_type: 'bearer',
    user,
  })
  useSession.getState().setPushSubscription({
    endpoint: ENDPOINT,
    p256dhKey: 'p256dh',
    authKey: 'auth',
    userAgent: 'test-agent',
  })

  await logout()

  expect(useSession.getState().status).toBe('anonymous')
  expect(useSession.getState().user).toBeNull()
  expect(useSession.getState().pushSubscription).toBeNull()
})
