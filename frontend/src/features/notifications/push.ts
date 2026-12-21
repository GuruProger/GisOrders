import { subscribePush, unsubscribePush } from '@/features/auth/api'
import { useSession } from '@/features/auth/session'
import { VAPID_PUBLIC_KEY } from '@/shared/config/env'

/** Result of an explicit user request to enable browser push notifications. */
export type PushEnableStatus =
  | 'subscribed'
  | 'unsupported'
  | 'denied'
  | 'unconfigured'
  | 'failed'

/**
 * Converts a base64url-encoded VAPID public key to a Uint8Array suitable for
 * `pushManager.subscribe({ applicationServerKey })`.
 */
function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const rawData = atob(base64)
  return new Uint8Array([...rawData].map((c) => c.charCodeAt(0)))
}

/** Encodes a Uint8Array to base64 (standard, with padding). */
function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary)
}

function pushConfigured(): boolean {
  return (
    Boolean(VAPID_PUBLIC_KEY) &&
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    typeof window !== 'undefined' &&
    'PushManager' in window
  )
}

/** True when an existing subscription was created with the current VAPID key. */
function sameApplicationServerKey(
  actual: ArrayBuffer | null | undefined,
  expected: Uint8Array,
): boolean {
  if (!actual) return false
  const actualBytes = new Uint8Array(actual)
  if (actualBytes.length !== expected.length) return false
  for (let index = 0; index < actualBytes.length; index += 1) {
    if (actualBytes[index] !== expected[index]) return false
  }
  return true
}

function notificationApi(): typeof Notification | undefined {
  if (typeof Notification !== 'undefined') return Notification
  if (typeof window !== 'undefined' && typeof window.Notification !== 'undefined') {
    return window.Notification
  }
  return undefined
}

/**
 * Current browser notification permission, or `'unsupported'` when the
 * Notification API is missing. Used to decide whether an automatic
 * subscription is allowed without a user gesture.
 */
export function pushPermission(): NotificationPermission | 'unsupported' {
  const Notifications = notificationApi()
  if (!Notifications) return 'unsupported'
  return Notifications.permission
}

let pendingSubscription: Promise<PushSubscription> | null = null

async function createBrowserSubscription(): Promise<PushSubscription> {
  const registration = await navigator.serviceWorker.register('/push-sw.js', {
    scope: '/',
  })
  await registration.update()

  const expectedKey = urlBase64ToUint8Array(VAPID_PUBLIC_KEY!)

  const existing = await registration.pushManager.getSubscription()
  if (existing) {
    // A stale subscription created with an old VAPID key can never receive
    // pushes from the current backend, so replace it instead of reusing it.
    if (sameApplicationServerKey(existing.options?.applicationServerKey, expectedKey)) {
      return existing
    }
    try {
      await existing.unsubscribe()
    } catch {
      // Ignore: the replacement subscription below is still created.
    }
  }

  return registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: expectedKey as unknown as BufferSource,
  })
}

/**
 * Single-flight: login auto-registration and the explicit "Автопоиск" click
 * can overlap; sharing one `pushManager.subscribe()` call avoids a second
 * concurrent subscribe that browsers may reject or hang on.
 */
function ensureBrowserSubscription(): Promise<PushSubscription> {
  if (!pendingSubscription) {
    pendingSubscription = createBrowserSubscription().finally(() => {
      pendingSubscription = null
    })
  }
  return pendingSubscription
}

/**
 * Sends the browser subscription to the backend and mirrors it into the
 * session. Resolves `false` when the keys are missing or the request fails.
 * Concurrent calls for one endpoint share a single request.
 */
let pendingBackendRegistration: { endpoint: string; promise: Promise<boolean> } | null = null

function sendSubscriptionToBackend(sub: PushSubscription): Promise<boolean> {
  if (pendingBackendRegistration?.endpoint === sub.endpoint) {
    return pendingBackendRegistration.promise
  }
  const promise = registerSubscriptionOnBackend(sub).finally(() => {
    if (pendingBackendRegistration?.promise === promise) {
      pendingBackendRegistration = null
    }
  })
  pendingBackendRegistration = { endpoint: sub.endpoint, promise }
  return promise
}

async function registerSubscriptionOnBackend(sub: PushSubscription): Promise<boolean> {
  const key = sub.getKey('p256dh')
  const auth = sub.getKey('auth')
  if (!key || !auth) return false

  const payload = {
    endpoint: sub.endpoint,
    p256dh_key: uint8ArrayToBase64(new Uint8Array(key)),
    auth_key: uint8ArrayToBase64(new Uint8Array(auth)),
    user_agent: navigator.userAgent,
  }

  try {
    await subscribePush(payload)
    useSession.getState().setPushSubscription({
      endpoint: sub.endpoint,
      p256dhKey: payload.p256dh_key,
      authKey: payload.auth_key,
      userAgent: payload.user_agent,
    })
    return true
  } catch (error) {
    if (import.meta.env.DEV) {
      console.warn('[push] failed to register subscription on backend:', error)
    }
    return false
  }
}

/** Number of live `registerPush` consumers (used to survive StrictMode). */
let activeRegistrations = 0

/**
 * Registers the custom service worker (`/push-sw.js`) and subscribes to Web Push
 * when the VAPID public key is configured, the user is authenticated and the
 * notification permission is already granted.
 *
 * It never requests permission: the prompt must come from an explicit user
 * gesture (`enablePushSubscription`, e.g. the auto-search switch), otherwise a
 * login-time prompt can burn the only chance to opt in.
 *
 * Returns a teardown function that unsubscribes from push when the session ends.
 */
export function registerPush(): (() => void) | null {
  if (!pushConfigured()) {
    return null
  }

  // Track live registrations so a StrictMode setup/cleanup/setup cycle does not
  // tear down the subscription the replacement registration is about to use.
  activeRegistrations += 1
  let cancelled = false
  let tornDown = false
  let subscriptionRef: PushSubscription | null = null

  async function init() {
    // `registerPush` runs right after login, outside any user gesture. Asking
    // for permission there would consume the single prompt browsers allow and
    // can permanently burn the opt-in, so the automatic path only subscribes
    // when the user already granted notifications (previous visit or the
    // explicit auto-search toggle, which requests permission from a gesture).
    if (pushPermission() !== 'granted') return
    try {
      const subscription = await ensureBrowserSubscription()
      // Cleanup may have run while the browser was still creating the
      // subscription. Drop the result without touching the backend so a later
      // registration can still own the shared subscription.
      if (cancelled) return
      subscriptionRef = subscription
      await sendSubscriptionToBackend(subscription)
    } catch (error) {
      // Push is optional: log and continue without it.
      if (import.meta.env.DEV) {
        console.warn('[push] subscription failed:', error)
      }
    }
  }

  const initPromise = init()

  return () => {
    if (tornDown) return
    tornDown = true
    cancelled = true
    activeRegistrations = Math.max(0, activeRegistrations - 1)
    const ref = subscriptionRef
    subscriptionRef = null

    // Wait for the in-flight init to settle before cleaning up: otherwise a
    // backend registration could complete after the unsubscribe. When another
    // registration is still active, leave the shared subscription alone.
    void initPromise
      .finally(() => {
        if (activeRegistrations === 0) {
          void cleanupPushSubscription(ref)
        }
      })
      .catch(() => {})
  }
}

/**
 * Unsubscribes the browser and removes the subscription on the backend on
 * logout. Falls back to the browser's current subscription because an explicit
 * `enablePushSubscription()` call may have created it after `registerPush()`.
 */
async function cleanupPushSubscription(ref: PushSubscription | null): Promise<void> {
  let subscription = ref
  if (!subscription && typeof navigator !== 'undefined') {
    try {
      const registration = await navigator.serviceWorker.getRegistration?.('/')
      subscription = (await registration?.pushManager.getSubscription()) ?? null
    } catch {
      // Ignore: cleanup is best-effort.
    }
  }
  if (subscription) {
    const endpoint = subscription.endpoint
    try {
      await subscription.unsubscribe()
    } catch {
      // Ignore: still try to drop the backend subscription.
    }
    try {
      await unsubscribePush(endpoint)
    } catch {
      // Ignore: cleanup is best-effort.
    }
  }
  useSession.getState().setPushSubscription(null)
}

/**
 * Explicit opt-in from a user gesture: asks for the browser notification
 * permission, registers the push worker and sends the subscription to the
 * backend. Unlike `registerPush`, failures are reported to the caller so the
 * UI can explain why auto-search could not be enabled.
 */
export async function enablePushSubscription(): Promise<PushEnableStatus> {
  if (!VAPID_PUBLIC_KEY) return 'unconfigured'
  if (
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator) ||
    typeof window === 'undefined' ||
    !('PushManager' in window)
  ) {
    return 'unsupported'
  }

  const Notifications = notificationApi()
  if (!Notifications) return 'unsupported'

  // Already granted: skip `requestPermission()`. This keeps a retry after the
  // user enabled notifications in site settings working even though the
  // browser no longer shows a prompt, and never asks twice in one gesture.
  let permission: NotificationPermission = Notifications.permission
  if (permission !== 'granted') {
    if (typeof Notifications.requestPermission !== 'function') return 'unsupported'
    try {
      permission = await Notifications.requestPermission()
    } catch (error) {
      if (import.meta.env.DEV) {
        console.warn('[push] permission request failed:', error)
      }
      return 'failed'
    }
    if (permission !== 'granted') return 'denied'
  }

  async function subscribeAndRegister(): Promise<PushEnableStatus> {
    const subscription = await ensureBrowserSubscription()
    const registered = await sendSubscriptionToBackend(subscription)
    return registered ? 'subscribed' : 'failed'
  }

  try {
    return await subscribeAndRegister()
  } catch (error) {
    // `ensureBrowserSubscription` is shared with login auto-registration. If
    // that attempt started before permission was granted it may reject; retry
    // once now that the user has explicitly allowed notifications.
    if (import.meta.env.DEV) {
      console.warn('[push] subscription failed, retrying once:', error)
    }
    try {
      return await subscribeAndRegister()
    } catch (retryError) {
      if (import.meta.env.DEV) {
        console.warn('[push] subscription failed:', retryError)
      }
      return 'failed'
    }
  }
}
