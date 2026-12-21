import { afterEach, expect, test, vi } from 'vitest'
import { subscribePush, unsubscribePush } from '@/features/auth/api'
import { useSession } from '@/features/auth/session'
import { enablePushSubscription, pushPermission, registerPush } from './push'

vi.mock('@/shared/config/env', () => ({
  VAPID_PUBLIC_KEY: 'AAAA',
  API_BASE_URL: '/api/v1',
}))

vi.mock('@/features/auth/api', () => ({
  subscribePush: vi.fn().mockResolvedValue(undefined),
  unsubscribePush: vi.fn().mockResolvedValue(undefined),
}))

function setNotification(value: unknown): void {
  Object.defineProperty(window, 'Notification', { configurable: true, value })
  Object.defineProperty(globalThis, 'Notification', { configurable: true, value })
}

function clearNotification(): void {
  Reflect.deleteProperty(window, 'Notification')
  Reflect.deleteProperty(globalThis, 'Notification')
}

interface NotificationMock {
  permission: NotificationPermission
  requestPermission: ReturnType<typeof vi.fn>
}

function installPushMocks(options: { permission?: NotificationPermission | 'missing' } = {}) {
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
  const register = vi.fn().mockResolvedValue(registration)
  const getRegistration = vi.fn().mockResolvedValue(registration)

  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register, getRegistration },
  })
  Object.defineProperty(window, 'PushManager', {
    configurable: true,
    value: class PushManager {},
  })

  let notification: NotificationMock | undefined
  if (options.permission !== 'missing') {
    const permission = options.permission ?? 'granted'
    notification = {
      permission,
      requestPermission: vi.fn().mockResolvedValue(permission),
    }
    setNotification(notification)
  }

  return { subscription, registration, register, notification }
}

afterEach(() => {
  vi.clearAllMocks()
  useSession.getState().clear()
  localStorage.clear()
  Reflect.deleteProperty(navigator, 'serviceWorker')
  Reflect.deleteProperty(window, 'PushManager')
  clearNotification()
})

test('enablePushSubscription subscribes when permission is already granted', async () => {
  const { subscription, registration, register, notification } = installPushMocks({
    permission: 'granted',
  })

  await expect(enablePushSubscription()).resolves.toBe('subscribed')

  // No second prompt: the permission was granted earlier.
  expect(notification?.requestPermission).not.toHaveBeenCalled()
  expect(register).toHaveBeenCalledWith('/push-sw.js', { scope: '/' })
  expect(registration.update).toHaveBeenCalled()
  expect(registration.pushManager.subscribe).toHaveBeenCalledTimes(1)
  expect(subscribePush).toHaveBeenCalledTimes(1)
  expect(vi.mocked(subscribePush).mock.calls[0]?.[0]).toMatchObject({
    endpoint: subscription.endpoint,
    user_agent: navigator.userAgent,
  })
  expect(useSession.getState().pushSubscription).toMatchObject({
    endpoint: subscription.endpoint,
  })
})

test('enablePushSubscription asks for permission from the user gesture while it is default', async () => {
  const { registration, notification } = installPushMocks({ permission: 'default' })
  notification?.requestPermission.mockResolvedValue('granted')

  await expect(enablePushSubscription()).resolves.toBe('subscribed')

  expect(notification?.requestPermission).toHaveBeenCalledTimes(1)
  expect(registration.pushManager.subscribe).toHaveBeenCalledTimes(1)
  expect(subscribePush).toHaveBeenCalledTimes(1)
})

test('pushPermission reports the current browser permission', () => {
  installPushMocks({ permission: 'default' })
  expect(pushPermission()).toBe('default')

  clearNotification()
  expect(pushPermission()).toBe('unsupported')
})

test('registerPush does not subscribe automatically while permission is default', async () => {
  const { subscription, registration, register } = installPushMocks({ permission: 'default' })

  const teardown = registerPush()
  expect(teardown).not.toBeNull()
  await new Promise((resolve) => setTimeout(resolve, 0))

  // A prompt outside a user gesture would burn the one chance to opt in.
  expect(register).not.toHaveBeenCalled()
  expect(registration.pushManager.subscribe).not.toHaveBeenCalled()
  expect(subscribePush).not.toHaveBeenCalled()
  expect(subscription.unsubscribe).not.toHaveBeenCalled()

  teardown?.()
})

test('registerPush does not subscribe automatically when permission was denied', async () => {
  const { registration, register } = installPushMocks({ permission: 'denied' })

  const teardown = registerPush()
  await new Promise((resolve) => setTimeout(resolve, 0))

  expect(register).not.toHaveBeenCalled()
  expect(registration.pushManager.subscribe).not.toHaveBeenCalled()
  expect(subscribePush).not.toHaveBeenCalled()

  teardown?.()
})

test('registerPush subscribes automatically when permission is already granted', async () => {
  const { subscription, registration } = installPushMocks({ permission: 'granted' })

  const teardown = registerPush()
  await vi.waitFor(() =>
    expect(registration.pushManager.subscribe).toHaveBeenCalledTimes(1),
  )
  await vi.waitFor(() => expect(subscribePush).toHaveBeenCalledTimes(1))
  expect(subscribePush).toHaveBeenCalledWith(
    expect.objectContaining({ endpoint: subscription.endpoint }),
  )

  teardown?.()
})

test('enablePushSubscription reports denied permission without subscribing', async () => {
  const { registration } = installPushMocks({ permission: 'denied' })

  await expect(enablePushSubscription()).resolves.toBe('denied')

  expect(registration.update).not.toHaveBeenCalled()
  expect(registration.pushManager.subscribe).not.toHaveBeenCalled()
  expect(subscribePush).not.toHaveBeenCalled()
  expect(useSession.getState().pushSubscription).toBeNull()
})

test('enablePushSubscription is unsupported when Notification is missing', async () => {
  installPushMocks({ permission: 'missing' })

  await expect(enablePushSubscription()).resolves.toBe('unsupported')
  expect(subscribePush).not.toHaveBeenCalled()
})

test('enablePushSubscription is unsupported when PushManager is missing', async () => {
  const { registration } = installPushMocks({ permission: 'granted' })
  Reflect.deleteProperty(window, 'PushManager')

  await expect(enablePushSubscription()).resolves.toBe('unsupported')
  expect(registration.update).not.toHaveBeenCalled()
  expect(subscribePush).not.toHaveBeenCalled()
})

test('enablePushSubscription reports failed when backend registration fails', async () => {
  installPushMocks({ permission: 'granted' })
  vi.mocked(subscribePush).mockRejectedValueOnce(new Error('network'))

  await expect(enablePushSubscription()).resolves.toBe('failed')
  expect(useSession.getState().pushSubscription).toBeNull()
})

test('registerPush teardown unsubscribes a subscription created later by enablePushSubscription', async () => {
  const { subscription, registration } = installPushMocks({ permission: 'granted' })
  registration.pushManager.subscribe.mockRejectedValueOnce(new Error('NotAllowedError'))

  const teardown = registerPush()
  expect(teardown).not.toBeNull()
  await vi.waitFor(() => expect(registration.pushManager.subscribe).toHaveBeenCalledTimes(1))

  await expect(enablePushSubscription()).resolves.toBe('subscribed')
  expect(registration.pushManager.subscribe).toHaveBeenCalledTimes(2)

  registration.pushManager.getSubscription.mockResolvedValueOnce(subscription)
  teardown?.()

  await vi.waitFor(() => expect(subscription.unsubscribe).toHaveBeenCalledTimes(1))
  expect(unsubscribePush).toHaveBeenCalledWith(subscription.endpoint)
  expect(useSession.getState().pushSubscription).toBeNull()
})

test('overlapping login registration and explicit enable share one subscribe', async () => {
  const { subscription, registration } = installPushMocks({ permission: 'granted' })
  let resolveSubscribe: (value: typeof subscription) => void = () => {}
  registration.pushManager.subscribe.mockImplementationOnce(
    () => new Promise((resolve) => {
      resolveSubscribe = resolve
    }),
  )

  const teardown = registerPush()
  const enabling = enablePushSubscription()
  await vi.waitFor(() => expect(registration.pushManager.subscribe).toHaveBeenCalledTimes(1))

  resolveSubscribe(subscription)
  await expect(enabling).resolves.toBe('subscribed')
  expect(registration.pushManager.subscribe).toHaveBeenCalledTimes(1)
  await vi.waitFor(() => expect(subscribePush).toHaveBeenCalledTimes(1))

  teardown?.()
  await vi.waitFor(() => expect(subscription.unsubscribe).toHaveBeenCalledTimes(1))
})

test('reuses an existing subscription when its VAPID key matches', async () => {
  const { registration } = installPushMocks({ permission: 'granted' })
  const existing = {
    endpoint: 'https://push.example/existing',
    options: { applicationServerKey: new Uint8Array([0, 0, 0]).buffer },
    getKey: () => new Uint8Array([1, 2, 3]).buffer,
    unsubscribe: vi.fn().mockResolvedValue(true),
  }
  registration.pushManager.getSubscription.mockResolvedValueOnce(existing)

  await expect(enablePushSubscription()).resolves.toBe('subscribed')

  expect(existing.unsubscribe).not.toHaveBeenCalled()
  expect(registration.pushManager.subscribe).not.toHaveBeenCalled()
  expect(subscribePush).toHaveBeenCalledWith(
    expect.objectContaining({ endpoint: existing.endpoint }),
  )
})

test('replaces an existing subscription created with a different VAPID key', async () => {
  const { subscription, registration } = installPushMocks({ permission: 'granted' })
  const stale = {
    endpoint: 'https://push.example/stale',
    options: { applicationServerKey: new Uint8Array([9, 9, 9]).buffer },
    getKey: () => new Uint8Array([1, 2, 3]).buffer,
    unsubscribe: vi.fn().mockResolvedValue(true),
  }
  registration.pushManager.getSubscription.mockResolvedValueOnce(stale)

  await expect(enablePushSubscription()).resolves.toBe('subscribed')

  expect(stale.unsubscribe).toHaveBeenCalledTimes(1)
  expect(registration.pushManager.subscribe).toHaveBeenCalledTimes(1)
  expect(subscribePush).toHaveBeenCalledWith(
    expect.objectContaining({ endpoint: subscription.endpoint }),
  )
})

test('teardown during an in-flight init drops the subscription without registering it', async () => {
  const { subscription, registration } = installPushMocks({ permission: 'granted' })
  let resolveSubscribe: (value: typeof subscription) => void = () => {}
  registration.pushManager.subscribe.mockImplementationOnce(
    () => new Promise((resolve) => {
      resolveSubscribe = resolve
    }),
  )

  const teardown = registerPush()
  await vi.waitFor(() => expect(registration.pushManager.subscribe).toHaveBeenCalledTimes(1))

  registration.pushManager.getSubscription.mockResolvedValue(subscription)
  teardown?.()
  resolveSubscribe(subscription)

  await vi.waitFor(() => expect(subscription.unsubscribe).toHaveBeenCalledTimes(1))
  expect(subscribePush).not.toHaveBeenCalled()
  expect(unsubscribePush).toHaveBeenCalledWith(subscription.endpoint)
  expect(useSession.getState().pushSubscription).toBeNull()
})

test('cleanup from a cancelled registration does not tear down a replacement', async () => {
  const { subscription, registration } = installPushMocks({ permission: 'granted' })
  let resolveSubscribe: (value: typeof subscription) => void = () => {}
  registration.pushManager.subscribe.mockImplementationOnce(
    () => new Promise((resolve) => {
      resolveSubscribe = resolve
    }),
  )

  const firstTeardown = registerPush()
  await vi.waitFor(() => expect(registration.pushManager.subscribe).toHaveBeenCalledTimes(1))
  firstTeardown?.()
  const secondTeardown = registerPush()

  resolveSubscribe(subscription)
  await vi.waitFor(() => expect(subscribePush).toHaveBeenCalledTimes(1))
  expect(registration.pushManager.subscribe).toHaveBeenCalledTimes(1)
  expect(subscription.unsubscribe).not.toHaveBeenCalled()

  secondTeardown?.()
  await vi.waitFor(() => expect(subscription.unsubscribe).toHaveBeenCalledTimes(1))
  expect(unsubscribePush).toHaveBeenCalledWith(subscription.endpoint)
})

test('enablePushSubscription retries once after joining a failed in-flight subscribe', async () => {
  const { subscription, registration } = installPushMocks({ permission: 'granted' })
  let rejectSubscribe: (error: Error) => void = () => {}
  registration.pushManager.subscribe
    .mockImplementationOnce(
      () => new Promise((_resolve, reject) => {
        rejectSubscribe = reject
      }),
    )
    .mockResolvedValueOnce(subscription)

  const teardown = registerPush()
  await vi.waitFor(() => expect(registration.pushManager.subscribe).toHaveBeenCalledTimes(1))

  const enabling = enablePushSubscription()
  // Let permission resolve and `enablePushSubscription` join the pending
  // subscription before failing it.
  await Promise.resolve()
  await Promise.resolve()
  rejectSubscribe(new Error('NotAllowedError'))

  await expect(enabling).resolves.toBe('subscribed')
  expect(registration.pushManager.subscribe).toHaveBeenCalledTimes(2)
  expect(subscribePush).toHaveBeenCalledTimes(1)

  registration.pushManager.getSubscription.mockResolvedValue(subscription)
  teardown?.()
  await vi.waitFor(() => expect(subscription.unsubscribe).toHaveBeenCalledTimes(1))
})

