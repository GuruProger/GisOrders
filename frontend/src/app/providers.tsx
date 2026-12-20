import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { bootstrap } from '@/features/auth/session'
import { attachSessionCacheReset } from '@/features/auth/session-cache'
import { useSession } from '@/features/auth/session'
import { subscribePush, unsubscribePush } from '@/features/auth/api'
import { VAPID_PUBLIC_KEY } from '@/shared/config/env'

export interface ToastAction {
  label: string
  onClick(): void
}

export interface ToastOptions {
  durationMs?: number
  action?: ToastAction
}

interface ToastEntry {
  id: number
  message: string
  action?: ToastAction
}

interface ToastContextValue {
  show: (message: string, options?: ToastOptions) => void
}

const ToastContext = createContext<ToastContextValue | null>(null)

export function useToast(): ToastContextValue {
  const context = useContext(ToastContext)
  if (!context) throw new Error('useToast must be used within ToastProvider')
  return context
}

const TOAST_TTL_MS = 4_000

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastEntry[]>([])
  const nextId = useRef(0)
  const timers = useRef(new Map<number, number>())

  useEffect(
    () => () => {
      for (const timer of timers.current.values()) window.clearTimeout(timer)
      timers.current.clear()
    },
    [],
  )

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id)
    if (timer !== undefined) {
      window.clearTimeout(timer)
      timers.current.delete(id)
    }
    setToasts((current) => current.filter((toast) => toast.id !== id))
  }, [])

  const show = useCallback((message: string, options?: ToastOptions) => {
    nextId.current += 1
    const id = nextId.current
    setToasts((current) => [...current, { id, message, action: options?.action }])
    const timer = window.setTimeout(() => {
      timers.current.delete(id)
      setToasts((current) => current.filter((toast) => toast.id !== id))
    }, options?.durationMs ?? TOAST_TTL_MS)
    timers.current.set(id, timer)
  }, [])

  const value = useMemo(() => ({ show }), [show])

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        role="status"
        className="pointer-events-none fixed inset-x-0 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-50 flex flex-col items-center gap-2 px-4 lg:bottom-6"
      >
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className="pointer-events-auto flex w-full max-w-md items-center gap-3 rounded-xl bg-forest-800 px-4 py-3 text-sm text-white shadow-lg"
          >
            <span className="min-w-0 flex-1">{toast.message}</span>
            {toast.action && (
              <button
                type="button"
                onClick={() => {
                  toast.action?.onClick()
                  dismiss(toast.id)
                }}
                className="shrink-0 rounded-lg px-2 py-1 font-semibold text-mint-300 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-leaf-500"
              >
                {toast.action.label}
              </button>
            )}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}

function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: 1, staleTime: 30_000 },
      mutations: { retry: false },
    },
  })
}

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

/**
 * Registers the custom service worker (`/push-sw.js`) and subscribes to Web Push
 * if VAPID public key is configured and the user is authenticated.
 *
 * Returns a teardown function that unsubscribes from push when the session ends.
 */
export function registerPush(): (() => void) | null {
  if (!VAPID_PUBLIC_KEY || !('serviceWorker' in navigator) || !('PushManager' in window)) {
    return null
  }

  let subscriptionRef: PushSubscription | null = null

  async function init() {
    try {
      const registration = await navigator.serviceWorker.register('/push-sw.js', {
        scope: '/',
      })
      await registration.update()

      const existing = await registration.pushManager.getSubscription()
      if (existing) {
        subscriptionRef = existing
        await sendSubscriptionToBackend(existing)
        return
      }

      const newSub = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY!) as unknown as BufferSource,
      })
      subscriptionRef = newSub
      await sendSubscriptionToBackend(newSub)
    } catch (error) {
      // Push is optional: log and continue without it.
      if (import.meta.env.DEV) {
        console.warn('[push] subscription failed:', error)
      }
    }
  }

  async function sendSubscriptionToBackend(sub: PushSubscription) {
    const key = sub.getKey('p256dh')
    const auth = sub.getKey('auth')
    if (!key || !auth) return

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
    } catch (error) {
      if (import.meta.env.DEV) {
        console.warn('[push] failed to register subscription on backend:', error)
      }
    }
  }

  void init()

  return () => {
    if (subscriptionRef) {
      const endpoint = subscriptionRef.endpoint
      void subscriptionRef.unsubscribe().then(async () => {
        try {
          await unsubscribePush(endpoint)
        } catch {
          // Ignore: cleanup is best-effort.
        }
        useSession.getState().setPushSubscription(null)
      })
    }
  }
}

export function AppProviders({ children }: { children: ReactNode }) {
  const [queryClient] = useState(createQueryClient)
  const pushSubscription = useSession((state) => state.pushSubscription)
  const setPushSubscription = useSession((state) => state.setPushSubscription)
  const status = useSession((state) => state.status)
  const userId = useSession((state) => state.user?.id ?? null)

  useEffect(() => {
    const detachSessionCacheReset = attachSessionCacheReset(queryClient)
    void bootstrap()

    return () => {
      detachSessionCacheReset()
    }
  }, [queryClient])

  // Push is tied to the authenticated user. Keying the effect on `status` and
  // `userId` registers right after login (without a reload) and tears the
  // subscription down on logout or when a different account signs in.
  useEffect(() => {
    if (status !== 'authenticated') return

    const unregisterPush = registerPush()
    return () => {
      unregisterPush?.()
    }
  }, [status, userId])

  // Sync push subscription state from the session into a local ref so the
  // component tree can react if needed.
  useEffect(() => {
    setPushSubscription(pushSubscription)
  }, [pushSubscription, setPushSubscription])

  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  )
}
