import { expect, test, type APIRequestContext } from '@playwright/test'
import { EXECUTOR_EMAIL, MOSCOW_CENTER, apiLogin, loginViaUi } from './helpers'

interface AutoSearchResponse {
  enabled: boolean
  lat: number
  lon: number
  radius_km: number
}

// Same dummy key playwright.config.ts passes as VITE_VAPID_PUBLIC_KEY to the
// dev server, so the fake subscription's applicationServerKey matches the app's.
const E2E_VAPID_PUBLIC_KEY =
  process.env.VITE_VAPID_PUBLIC_KEY ??
  'BIdPyhrkrZ-X2FIP2CajMoOFKM3MItNQdyzv3weyGAN6AiRksvkLs-P8467GnCMmvmeLFAMLW1VWhY1Pghglt7I'

function authHeaders(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` }
}

async function deleteAllPushSubscriptions(
  request: APIRequestContext,
  token: string,
): Promise<void> {
  const response = await request.get('/api/v1/users/push/subscriptions', {
    headers: authHeaders(token),
  })
  if (!response.ok()) return
  const subscriptions = (await response.json()) as Array<{ endpoint: string }>
  for (const subscription of subscriptions) {
    await request.delete(
      `/api/v1/users/push/subscribe?endpoint=${encodeURIComponent(subscription.endpoint)}`,
      { headers: authHeaders(token) },
    )
  }
}

/** Best-effort reset: no leftover auto-search or push subscriptions from a previous run. */
async function resetExecutorPushState(
  request: APIRequestContext,
  token: string,
): Promise<void> {
  await request.delete('/api/v1/users/me/auto-search', {
    headers: authHeaders(token),
  })
  await deleteAllPushSubscriptions(request, token)
}

/**
 * Scenario: an executor enables auto-search from the UI.
 *
 * The browser Push API is mocked before login so no real push service is
 * contacted: Notification permission is granted, `/push-sw.js` registration
 * exposes a fake `pushManager` with a stable subscription endpoint on an
 * allowlisted host, and `getSubscription()` keeps returning that same
 * subscription after the first `subscribe()` call. Both the automatic
 * `registerPush()` on login and the explicit click therefore register one
 * endpoint, which must appear in the backend subscription list.
 */
test('executor enables auto-search and registers a push subscription', async ({
  page,
  request,
  browserName,
}) => {
  // WebKit does not let the test replace navigator.serviceWorker/PushManager
  // with a stub that survives the app's feature detection, so this scenario
  // runs only in Chromium.
  test.skip(browserName !== 'chromium', 'WebKit cannot stub the browser Push API')

  const endpoint = `https://fcm.googleapis.com/fcm/send/e2e-executor-${Date.now()}`
  const executor = await apiLogin(request, EXECUTOR_EMAIL)
  await resetExecutorPushState(request, executor.access_token)

  await page.addInitScript(
    ({ mockEndpoint, vapidKey }: { mockEndpoint: string; vapidKey: string }) => {
      const padding = '='.repeat((4 - (vapidKey.length % 4)) % 4)
      const base64 = (vapidKey + padding).replace(/-/g, '+').replace(/_/g, '/')
      const rawKey = atob(base64)
      const vapidBytes = new Uint8Array([...rawKey].map((char) => char.charCodeAt(0)))
      const applicationServerKey = vapidBytes.buffer as ArrayBuffer

      const p256dh = new Uint8Array(65)
      p256dh[0] = 0x04
      for (let index = 1; index < p256dh.length; index += 1) p256dh[index] = index
      const auth = new Uint8Array(16)
      for (let index = 0; index < auth.length; index += 1) auth[index] = index + 1
      const p256dhBuffer = p256dh.buffer as ArrayBuffer
      const authBuffer = auth.buffer as ArrayBuffer

      interface FakeSubscription {
        endpoint: string
        expirationTime: null
        options: { applicationServerKey: ArrayBuffer }
        getKey: (name: string) => ArrayBuffer | null
        unsubscribe: () => Promise<boolean>
        toJSON: () => { endpoint: string }
      }

      let currentSubscription: FakeSubscription | null = null

      const subscription: FakeSubscription = {
        endpoint: mockEndpoint,
        expirationTime: null,
        options: { applicationServerKey },
        getKey: (name: string): ArrayBuffer | null => {
          if (name === 'p256dh') return p256dhBuffer
          if (name === 'auth') return authBuffer
          return null
        },
        unsubscribe: async () => {
          currentSubscription = null
          return true
        },
        toJSON: () => ({ endpoint: mockEndpoint }),
      }

      const registration = {
        scope: '/',
        update: async () => undefined,
        unregister: async () => true,
        pushManager: {
          getSubscription: async () => currentSubscription,
          subscribe: async () => {
            currentSubscription = subscription
            return subscription
          },
        },
      }

      const serviceWorkerMock = {
        register: async () => registration,
        getRegistration: async () => registration,
        ready: Promise.resolve(registration),
        controller: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }

      const notificationMock = {
        permission: 'granted',
        requestPermission: () => Promise.resolve('granted'),
      }

      try {
        Object.defineProperty(window, 'Notification', {
          configurable: true,
          value: notificationMock,
        })
      } catch {
        Object.defineProperty(window, 'Notification', {
          configurable: true,
          value: notificationMock,
          writable: true,
        })
      }

      if (!('PushManager' in window)) {
        Object.defineProperty(window, 'PushManager', {
          configurable: true,
          value: class PushManager {},
        })
      }

      try {
        Object.defineProperty(navigator, 'serviceWorker', {
          configurable: true,
          value: serviceWorkerMock,
        })
      } catch {
        Object.defineProperty(Navigator.prototype, 'serviceWorker', {
          configurable: true,
          value: serviceWorkerMock,
        })
      }
    },
    { mockEndpoint: endpoint, vapidKey: E2E_VAPID_PUBLIC_KEY },
  )

  try {
    await loginViaUi(page, EXECUTOR_EMAIL, 'executor')

    const toggle = page.getByRole('switch', { name: 'Автопоиск' })
    await expect(toggle).toBeVisible()
    await expect(toggle).toHaveAttribute('aria-checked', 'false')

    await toggle.click()

    await expect(page.getByText('Автопоиск включён')).toBeVisible()
    await expect(toggle).toHaveAttribute('aria-checked', 'true')

    // The UI stores the current feed point and default radius (10 km).
    const autoSearchResponse = await request.get('/api/v1/users/me/auto-search', {
      headers: authHeaders(executor.access_token),
    })
    expect(autoSearchResponse.ok()).toBe(true)
    const autoSearch = (await autoSearchResponse.json()) as AutoSearchResponse
    expect(autoSearch).toMatchObject({
      enabled: true,
      lat: MOSCOW_CENTER.lat,
      lon: MOSCOW_CENTER.lon,
      radius_km: 10,
    })

    const subscriptionsResponse = await request.get('/api/v1/users/push/subscriptions', {
      headers: authHeaders(executor.access_token),
    })
    expect(subscriptionsResponse.ok()).toBe(true)
    const subscriptions = (await subscriptionsResponse.json()) as Array<{
      endpoint: string
    }>
    const matching = subscriptions.filter((item) => item.endpoint === endpoint)
    expect(matching).toHaveLength(1)
  } finally {
    await request.delete('/api/v1/users/me/auto-search', {
      headers: authHeaders(executor.access_token),
    })
    await request.delete(
      `/api/v1/users/push/subscribe?endpoint=${encodeURIComponent(endpoint)}`,
      { headers: authHeaders(executor.access_token) },
    )
    // Drop any subscription created by a concurrent login flow if the click
    // never ran; the unique endpoint makes this a safe best-effort cleanup.
    await deleteAllPushSubscriptions(request, executor.access_token)
  }
})
