import { useMutation } from '@tanstack/react-query'
import { apiRequest } from '@/api/client'
import { ApiError } from '@/api/errors'
import type { TokenPair, User } from '@/api/types'
import { useSession } from './session'

const JSON_HEADERS = { 'Content-Type': 'application/json' }

export interface Credentials {
  email: string
  password: string
}

export interface RegisterPayload {
  email: string
  username: string
  phone_number: string | null
  password: string
}

export async function login(email: string, password: string): Promise<TokenPair> {
  const { data } = await apiRequest<TokenPair>('/users/login/json', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ email, password }),
  })

  useSession.getState().setSession(data)
  return data
}

/** Creates the account and signs the new user in straight away. */
export async function register(payload: RegisterPayload): Promise<TokenPair> {
  await apiRequest<User>('/users/register', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })

  return login(payload.email, payload.password)
}

export async function logout(): Promise<void> {
  try {
    // The refresh token is an HttpOnly cookie, so the browser sends it with
    // this same-origin request; no token is read from JS or put in the body.
    await apiRequest<null>('/users/logout', { method: 'POST' })
  } finally {
    // Remove the browser subscription while the access token is still in the
    // session: `clear()` below drops it, so the cleanup in providers/push.ts
    // would otherwise call the backend unauthenticated and get a 401.
    const endpoint = useSession.getState().pushSubscription?.endpoint
    if (endpoint) {
      try {
        await unsubscribePush(endpoint)
      } catch {
        // Best-effort: the local session is cleared regardless.
      }
    }
    // The local session is over even when the server call fails.
    useSession.getState().clear()
  }
}

export function useLogin() {
  return useMutation({
    mutationFn: (credentials: Credentials) => login(credentials.email, credentials.password),
  })
}

export function useRegister() {
  return useMutation({
    mutationFn: (payload: RegisterPayload) => register(payload),
  })
}

export interface ForgotPasswordPayload {
  email: string
}

export interface ResetPasswordPayload {
  token: string
  new_password: string
}

export interface VerifyEmailPayload {
  token: string
}

/** Запрашивает инструкцию по сбросу пароля на указанный email. */
export async function forgotPassword(email: string): Promise<{ detail: string }> {
  const { data } = await apiRequest<{ detail: string }>('/users/forgot-password', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ email }),
  })

  return data
}

/** Сбрасывает пароль по одноразовому токену из ссылки в письме. */
export async function resetPassword(token: string, newPassword: string): Promise<void> {
  await apiRequest<null>('/users/reset-password', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ token, new_password: newPassword }),
  })
}

/** Подтверждает email по токену из письма. */
export async function verifyEmail(token: string): Promise<void> {
  await apiRequest<null>('/users/verify-email', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ token }),
  })
}

export function useForgotPassword() {
  return useMutation({
    mutationFn: (email: string) => forgotPassword(email),
  })
}

export function useResetPassword() {
  return useMutation({
    mutationFn: ({ token, new_password }: ResetPasswordPayload) =>
      resetPassword(token, new_password),
  })
}

export function useVerifyEmail() {
  return useMutation({
    mutationFn: (token: string) => verifyEmail(token),
  })
}

/** Human-readable message for a mutation failure, or `null` on success. */
export function mutationErrorMessage(error: unknown, fallback: string): string | null {
  if (!error) return null
  if (error instanceof ApiError) return error.message
  return fallback
}

/** Web Push subscription payload sent to the backend. */
export interface PushSubscriptionPayload {
  endpoint: string
  p256dh_key: string
  auth_key: string
  user_agent: string | null
}

/** Subscribe the current user to Web Push notifications. */
export async function subscribePush(
  payload: PushSubscriptionPayload,
): Promise<void> {
  await apiRequest<null>('/users/push/subscribe', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

/** Unsubscribe the current user from Web Push notifications. */
export async function unsubscribePush(endpoint: string): Promise<void> {
  await apiRequest<null>(
    `/users/push/subscribe?endpoint=${encodeURIComponent(endpoint)}`,
    { method: 'DELETE', headers: JSON_HEADERS },
  )
}

export function useSubscribePush() {
  return useMutation({
    mutationFn: (payload: PushSubscriptionPayload) => subscribePush(payload),
  })
}

export function useUnsubscribePush() {
  return useMutation({
    mutationFn: (endpoint: string) => unsubscribePush(endpoint),
  })
}
