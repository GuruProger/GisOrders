import { act, cleanup, render, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { subscribePush, unsubscribePush } from '@/features/auth/api'
import { useSession } from '@/features/auth/session'
import { server } from '@/test/msw'
import { AppProviders, registerPush } from './providers'

vi.mock('@/shared/config/env', () => ({
  VAPID_PUBLIC_KEY: 'AAAA',
  API_BASE_URL: '/api/v1',
}))

vi.mock('@/features/auth/api', () => ({
  subscribePush: vi.fn().mockResolvedValue(undefined),
  unsubscribePush: vi.fn().mockResolvedValue(undefined),
}))

const user = {
  id: 7,
  email: 'a@b.c',
  username: 'anna',
  phone_number: null,
  is_admin: false,
  is_active: true,
}

function installPushMocks() {
  const subscription = {
    endpoint: 'https://push.example/sub',
    getKey: () => new Uint8Array([1, 2, 3]).buffer,
    unsubscribe: vi.fn().mockResolvedValue(true),
  }
  const registration = {
    update: vi.fn().mockResolvedValue(undefined),
    pushManager: {
      getSubscription: vi.fn().mockResolvedValue(null),
      subscribe: vi.fn().mockResolvedValue(subscription),
    },
  }

  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register: vi.fn().mockResolvedValue(registration) },
  })
  Object.defineProperty(window, 'PushManager', {
    configurable: true,
    value: class PushManager {},
  })
  // Automatic registration only subscribes when permission was already granted
  // (the prompt itself needs a user gesture).
  Object.defineProperty(window, 'Notification', {
    configurable: true,
    value: { permission: 'granted', requestPermission: vi.fn().mockResolvedValue('granted') },
  })

  return { subscription }
}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))

afterEach(() => {
  cleanup()
  server.resetHandlers()
  vi.clearAllMocks()
  useSession.getState().clear()
  localStorage.clear()
  Reflect.deleteProperty(navigator, 'serviceWorker')
  Reflect.deleteProperty(window, 'PushManager')
  Reflect.deleteProperty(window, 'Notification')
})

afterAll(() => server.close())

test('registerPush subscribes the browser and posts it to the backend', async () => {
  const { subscription } = installPushMocks()

  const teardown = registerPush()
  expect(teardown).not.toBeNull()

  await waitFor(() => expect(subscribePush).toHaveBeenCalledTimes(1))
  expect(vi.mocked(subscribePush).mock.calls[0]?.[0]).toMatchObject({
    endpoint: subscription.endpoint,
    user_agent: navigator.userAgent,
  })

  teardown?.()

  await waitFor(() =>
    expect(unsubscribePush).toHaveBeenCalledWith(subscription.endpoint),
  )
  expect(subscription.unsubscribe).toHaveBeenCalled()
})

test('registers push after login without a reload and unsubscribes on logout', async () => {
  installPushMocks()

  server.use(
    http.post('/api/v1/users/refresh', () =>
      HttpResponse.json({
        access_token: 'fresh-access',
        token_type: 'bearer',
        user,
      }),
    ),
    http.get('/api/v1/users/me', () => HttpResponse.json(user)),
  )

  render(
    <AppProviders>
      <div>app</div>
    </AppProviders>,
  )

  await waitFor(() => expect(subscribePush).toHaveBeenCalledTimes(1))

  act(() => {
    useSession.getState().clear()
  })

  await waitFor(() => expect(unsubscribePush).toHaveBeenCalled())
})

test('does not subscribe on login when notification permission is still default', async () => {
  installPushMocks()
  Object.defineProperty(window, 'Notification', {
    configurable: true,
    value: { permission: 'default', requestPermission: vi.fn().mockResolvedValue('default') },
  })

  const teardown = registerPush()
  expect(teardown).not.toBeNull()

  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(subscribePush).not.toHaveBeenCalled()

  teardown?.()
})
