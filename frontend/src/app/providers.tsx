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
import { registerPush } from '@/features/notifications/push'

export { registerPush } from '@/features/notifications/push'

export interface ToastAction {
  label: string
  onClick(): void
}

export type ToastTone = 'success' | 'error'

export interface ToastOptions {
  durationMs?: number
  action?: ToastAction
  /** Overrides the tone inferred from the message text. */
  tone?: ToastTone
}

interface ToastEntry {
  id: number
  message: string
  tone: ToastTone
  durationMs: number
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

/**
 * Existing call sites show failures as «Не удалось…» / «Ошибка…». Inferring
 * the tone keeps those messages assertive without editing every page, while
 * successes stay in a polite `status` region (used by the admin e2e).
 */
const ERROR_MESSAGE = /^(?:не удалось|ошибка|не получилось)/i

function inferTone(message: string, options?: ToastOptions): ToastTone {
  if (options?.tone) return options.tone
  return ERROR_MESSAGE.test(message.trim()) ? 'error' : 'success'
}

/**
 * One toast with its own auto-dismiss timer. Hovering or focusing pauses the
 * countdown, so a keyboard user can reach the action or close button; the
 * timer resumes from the remaining time on leave/blur.
 */
function ToastItem({
  toast,
  onDismiss,
}: {
  toast: ToastEntry
  onDismiss: (id: number) => void
}) {
  const [paused, setPaused] = useState(false)
  const remaining = useRef(toast.durationMs)
  const startedAt = useRef(0)

  useEffect(() => {
    if (paused) return
    startedAt.current = Date.now()
    const timer = window.setTimeout(() => onDismiss(toast.id), remaining.current)
    return () => {
      window.clearTimeout(timer)
      remaining.current = Math.max(0, remaining.current - (Date.now() - startedAt.current))
    }
  }, [paused, onDismiss, toast.id])

  return (
    <div
      role={toast.tone === 'error' ? 'alert' : 'status'}
      aria-live={toast.tone === 'error' ? 'assertive' : 'polite'}
      aria-atomic="true"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setPaused(false)
        }
      }}
      className="pointer-events-auto flex w-full max-w-md items-start gap-2 rounded-[var(--radius-card)] bg-forest-800 px-4 py-3 text-sm text-white shadow-[var(--shadow-toast)]"
    >
      <span className="min-w-0 flex-1 py-0.5">{toast.message}</span>
      {toast.action && (
        <button
          type="button"
          onClick={() => {
            toast.action?.onClick()
            onDismiss(toast.id)
          }}
          className="shrink-0 rounded-lg px-2 py-1 font-semibold text-mint-300 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-leaf-500"
        >
          {toast.action.label}
        </button>
      )}
      <button
        type="button"
        aria-label="Закрыть уведомление"
        onClick={() => onDismiss(toast.id)}
        className="-mr-1 grid size-8 shrink-0 place-items-center rounded-lg text-white/80 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-leaf-500"
      >
        <span aria-hidden="true" className="text-lg leading-none">
          ×
        </span>
      </button>
    </div>
  )
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastEntry[]>([])
  const nextId = useRef(0)

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id))
  }, [])

  const show = useCallback((message: string, options?: ToastOptions) => {
    nextId.current += 1
    const id = nextId.current
    setToasts((current) => [
      ...current,
      {
        id,
        message,
        tone: inferTone(message, options),
        durationMs: options?.durationMs ?? TOAST_TTL_MS,
        action: options?.action,
      },
    ])
  }, [])

  const value = useMemo(() => ({ show }), [show])

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-[var(--toast-offset)] z-[var(--z-toast)] flex flex-col items-center gap-2 px-4">
        {toasts.map((toast) => (
          <ToastItem key={toast.id} toast={toast} onDismiss={dismiss} />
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

export function AppProviders({ children }: { children: ReactNode }) {
  const [queryClient] = useState(createQueryClient)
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

  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  )
}
