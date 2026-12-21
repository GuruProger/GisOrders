import { create } from 'zustand'
import { apiRequest } from '@/api/client'
import { isAuthenticationError } from '@/api/errors'
import { onSessionExpired, refreshSession } from '@/api/refresh'
import { setAccessToken } from '@/api/token'
import type { TokenPair, User } from '@/api/types'
import { clearPendingMessages } from '@/features/chat/pending'
import { clearLegacyRefreshToken } from '@/shared/lib/storage'

export type SessionStatus = 'loading' | 'anonymous' | 'authenticated'

export interface PushSubscriptionState {
  endpoint: string
  p256dhKey: string
  authKey: string
  userAgent: string | null
}

export interface SessionState {
  user: User | null
  status: SessionStatus
  pushSubscription: PushSubscriptionState | null
  setSession: (pair: TokenPair) => void
  /** Replaces the profile after a successful `PATCH /users/me` (ruling P40). */
  setUser: (user: User) => void
  /** Stores the Web Push subscription after a successful browser subscription. */
  setPushSubscription: (sub: PushSubscriptionState | null) => void
  clear: () => void
}

/**
 * Session state shared by the router guards and the auth forms. The access
 * token itself lives in the api module; the refresh token lives in an
 * HttpOnly cookie managed by the browser.
 */
export const useSession = create<SessionState>((set) => ({
  user: null,
  status: 'loading',
  pushSubscription: null,

  setSession: (pair) => {
    setAccessToken(pair.access_token)
    stopProfileRetries()
    set({ user: pair.user, status: 'authenticated' })
  },

  setUser: (user) => {
    stopProfileRetries()
    set({ user })
  },

  setPushSubscription: (sub) => {
    set({ pushSubscription: sub })
  },

  clear: () => {
    setAccessToken(null)
    stopProfileRetries()
    // Another account must never inherit this session's queued chat drafts.
    // `pending.ts` stays free of session imports, so there is no cycle.
    clearPendingMessages()
    set({ user: null, status: 'anonymous', pushSubscription: null })
  },
}))

/**
 * Bounded background retry of `GET /users/me` after a transient restore
 * failure (audit P1.6). Without it a flaky network leaves the session
 * `authenticated` with `user === null` forever, so role-specific UI breaks.
 * Attempts stop on a restored user, a cleared session, an auth error or after
 * the last backoff step; the `online` event retries sooner when the network
 * comes back.
 */
const PROFILE_RETRY_DELAYS_MS = [1_000, 3_000, 10_000] as const

let retryGeneration = 0
let retryAttempt = 0
let retryTimer: ReturnType<typeof setTimeout> | null = null
let retryRunning = false
let onlineListening = false

function needsProfileRestore(): boolean {
  const { status, user } = useSession.getState()
  return status === 'authenticated' && user === null
}

/**
 * Cancels pending restores and invalidates results of an in-flight one. Called
 * on sign-in, profile update and sign-out so a late response never overwrites
 * a newer session state.
 */
function stopProfileRetries(): void {
  retryGeneration += 1
  retryAttempt = 0
  if (retryTimer !== null) {
    clearTimeout(retryTimer)
    retryTimer = null
  }
  if (onlineListening && typeof window !== 'undefined') {
    window.removeEventListener('online', handleOnline)
    onlineListening = false
  }
}

function handleOnline(): void {
  if (!needsProfileRestore()) {
    stopProfileRetries()
    return
  }
  if (retryTimer !== null) {
    clearTimeout(retryTimer)
    retryTimer = null
  }
  retryAttempt = 0
  void runProfileRetry()
}

function scheduleProfileRetry(): void {
  if (!needsProfileRestore()) {
    stopProfileRetries()
    return
  }
  if (retryRunning || retryTimer !== null) return

  const delay = PROFILE_RETRY_DELAYS_MS[retryAttempt]
  if (delay === undefined) {
    // Bounded: no more automatic attempts, so the UI never loops on failure.
    stopProfileRetries()
    return
  }

  retryTimer = setTimeout(() => {
    retryTimer = null
    void runProfileRetry()
  }, delay)

  if (!onlineListening && typeof window !== 'undefined') {
    onlineListening = true
    window.addEventListener('online', handleOnline)
  }
}

/** Returns `true` when retrying should stop (success, auth error or stale). */
async function attemptProfileRestore(generation: number): Promise<boolean> {
  try {
    const { data } = await apiRequest<User>('/users/me')
    // Ignore a stale response: the user signed out or into another account
    // while the request was in flight.
    if (generation !== retryGeneration || !needsProfileRestore()) return true
    useSession.setState({ user: data })
    return true
  } catch (error) {
    if (generation !== retryGeneration) return true
    if (isAuthenticationError(error)) {
      useSession.getState().clear()
      return true
    }
    return false
  }
}

async function runProfileRetry(): Promise<void> {
  if (retryRunning) return
  retryRunning = true
  const generation = retryGeneration
  let restored = false
  try {
    restored = await attemptProfileRestore(generation)
  } finally {
    retryRunning = false
  }

  if (generation !== retryGeneration) return
  if (restored) {
    stopProfileRetries()
    return
  }
  retryAttempt += 1
  scheduleProfileRetry()
}

let bootstrapPromise: Promise<void> | null = null

async function restoreSession(): Promise<void> {
  // Drop tokens left by versions that stored the refresh token in JS.
  clearLegacyRefreshToken()

  try {
    await refreshSession()
    const { data } = await apiRequest<User>('/users/me')
    useSession.setState({ user: data, status: 'authenticated' })
  } catch (error) {
    if (isAuthenticationError(error)) {
      // Rejected credentials mean there is nothing to restore. Clearing the
      // store also drops the in-memory access token and queued drafts.
      useSession.getState().clear()
      return
    }

    // Offline, timeout or 5xx: keep the cookie so the session can be
    // recovered. Treat the user as signed in without profile data so guarded
    // routes render instead of redirecting to /login; the profile is retried
    // in the background (see `scheduleProfileRetry`).
    useSession.setState({ user: null, status: 'authenticated' })
    scheduleProfileRetry()
  }
}

/**
 * Restores the session once per page load. Idempotent so React StrictMode's
 * double effect invocation does not trigger a second refresh.
 */
export function bootstrap(): Promise<void> {
  if (!bootstrapPromise) bootstrapPromise = restoreSession()
  return bootstrapPromise
}

onSessionExpired(() => {
  useSession.getState().clear()
})
