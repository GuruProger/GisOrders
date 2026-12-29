import { refreshSession } from '@/api/refresh'
import type { Message } from '@/api/types'

export type ChatEvent =
  | { type: 'message.created'; message: Message }
  | { type: 'message.read'; chat_id: number; user_id: number; count: number }
  | { type: 'typing'; chat_id: number; user_id: number; is_typing: boolean }

/**
 * Why the socket gave up for good. `no-access` is a closed conversation or a
 * revoked membership (4403/4404); `auth-failed` means the session could not be
 * refreshed. Neither is transient, so the composer must stop accepting text.
 */
export type ChatSocketStopReason = 'no-access' | 'auth-failed'

export interface ChatSocketOptions {
  chatId: number
  getToken(): string | null
  onEvent(event: ChatEvent): void
  onStatus(status: 'online' | 'offline'): void
  onError?(message: string): void
  /** Called once when the socket stops permanently; never for transient drops. */
  onStopped?(reason: ChatSocketStopReason): void
}

export interface ChatSocket {
  close(): void
  reconnectNow(): void
  sendTyping(isTyping: boolean): void
  sendRead(): void
  /** True after a terminal stop (no access / failed auth); reconnects are off. */
  isStopped(): boolean
}

const MAX_RECONNECT_DELAY = 30_000
const JITTER_RATIO = 0.2
export const HEARTBEAT_INTERVAL_MS = 25_000
export const TYPING_THROTTLE_MS = 2_000

const OPEN = 1

/** Exponential backoff with ±20% jitter; the cap applies before jitter. */
export function nextReconnectDelay(attempt: number): number {
  const base = Math.min(1000 * 2 ** Math.max(0, attempt), MAX_RECONNECT_DELAY)
  const jitter = base * JITTER_RATIO * (Math.random() * 2 - 1)
  return Math.round(base + jitter)
}

/**
 * `VITE_WS_URL` wins when set (it is the socket base including `/api/v1`);
 * otherwise derive `ws(s)://host/api/v1` from the current page.
 */
export function chatSocketUrl(chatId: number): string {
  const configured = (import.meta.env.VITE_WS_URL as string | undefined)?.trim()
  const base =
    configured && configured !== ''
      ? configured
      : `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/api/v1`

  return `${base.replace(/\/+$/, '')}/ws/chats/${chatId}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function toMessage(value: unknown): Message | null {
  if (!isRecord(value)) return null

  const { id, chat_id, sender_id, text, is_read, created_at } = value
  if (
    typeof id !== 'number' ||
    !Number.isFinite(id) ||
    typeof chat_id !== 'number' ||
    !Number.isFinite(chat_id) ||
    typeof sender_id !== 'number' ||
    !Number.isFinite(sender_id) ||
    typeof text !== 'string' ||
    typeof is_read !== 'boolean' ||
    typeof created_at !== 'string' ||
    Number.isNaN(Date.parse(created_at))
  ) {
    return null
  }

  return { id, chat_id, sender_id, text, is_read, created_at }
}

function toChatEvent(frame: Record<string, unknown>): ChatEvent | null {
  if (frame.type === 'message.created') {
    const message = toMessage(frame.message)
    return message === null ? null : { type: 'message.created', message }
  }

  if (
    frame.type === 'message.read' &&
    typeof frame.chat_id === 'number' &&
    typeof frame.user_id === 'number' &&
    typeof frame.count === 'number'
  ) {
    return {
      type: 'message.read',
      chat_id: frame.chat_id,
      user_id: frame.user_id,
      count: frame.count,
    }
  }

  if (
    frame.type === 'typing' &&
    typeof frame.chat_id === 'number' &&
    typeof frame.user_id === 'number' &&
    typeof frame.is_typing === 'boolean'
  ) {
    return {
      type: 'typing',
      chat_id: frame.chat_id,
      user_id: frame.user_id,
      is_typing: frame.is_typing,
    }
  }

  return null
}

/**
 * Keeps one authenticated socket per chat: it authorises with the first frame,
 * reconnects with jittered backoff, refreshes the token once on 4401 and stops
 * permanently on 4403/4404. `auth.ok`, `pong` and error frames stay internal.
 */
export function createChatSocket(options: ChatSocketOptions): ChatSocket {
  let socket: WebSocket | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null
  let attempt = 0
  let closed = false
  let stopped = false
  let terminal = false
  let refreshedOnce = false
  let lastTypingSent: boolean | null = null
  let lastTypingAt = 0

  function clearTimer(): void {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
  }

  function clearHeartbeat(): void {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer)
      heartbeatTimer = null
    }
  }

  function startHeartbeat(): void {
    clearHeartbeat()
    heartbeatTimer = setInterval(() => {
      send({ type: 'ping' })
    }, HEARTBEAT_INTERVAL_MS)
  }

  /** Stops for good and reports why; transient drops never come here. */
  function stop(reason: ChatSocketStopReason, message: string): void {
    stopped = true
    terminal = true
    clearTimer()
    clearHeartbeat()
    options.onError?.(message)
    options.onStopped?.(reason)
  }

  function scheduleReconnect(nextAttempt: number): void {
    if (closed || stopped) return
    clearTimer()
    const delay = nextReconnectDelay(nextAttempt)
    attempt = nextAttempt + 1
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      connect()
    }, delay)
  }

  function handleFrame(frame: Record<string, unknown>): void {
    if (frame.type === 'auth.ok') {
      attempt = 0
      refreshedOnce = false
      options.onStatus('online')
      startHeartbeat()
      return
    }

    const event = toChatEvent(frame)
    if (event) options.onEvent(event)
  }

  function connect(): void {
    if (closed || stopped) return

    clearHeartbeat()
    lastTypingSent = null
    lastTypingAt = 0
    const current = new WebSocket(chatSocketUrl(options.chatId))
    socket = current

    current.onopen = () => {
      current.send(
        JSON.stringify({ type: 'auth', token: options.getToken() ?? '' }),
      )
    }

    current.onmessage = (event) => {
      let frame: unknown
      try {
        frame = JSON.parse(String(event.data))
      } catch {
        return
      }
      if (isRecord(frame)) handleFrame(frame)
    }

    current.onclose = (event: CloseEvent) => {
      if (socket !== current) return
      socket = null
      clearHeartbeat()
      options.onStatus('offline')
      if (closed || stopped) return

      if (event.code === 4403 || event.code === 4404) {
        stop('no-access', 'Нет доступа к чату')
        return
      }

      if (event.code === 4401 && !refreshedOnce) {
        refreshedOnce = true
        clearTimer()
        void refreshSession()
          .then(() => scheduleReconnect(0))
          .catch(() => {
            stop('auth-failed', 'Не удалось авторизоваться')
          })
        return
      }

      scheduleReconnect(attempt)
    }
  }

  function send(payload: Record<string, unknown>): boolean {
    if (closed || stopped || socket === null || socket.readyState !== OPEN) {
      return false
    }
    socket.send(JSON.stringify(payload))
    return true
  }

  connect()

  return {
    close() {
      closed = true
      stopped = true
      clearTimer()
      clearHeartbeat()
      const current = socket
      socket = null
      current?.close()
    },
    reconnectNow() {
      if (closed || stopped) return
      // An open or handshaking socket is already the fast path.
      if (socket !== null && (socket.readyState === 0 || socket.readyState === OPEN)) return
      clearTimer()
      attempt = 0
      connect()
    },
    sendTyping(isTyping: boolean) {
      if (!isTyping) {
        if (lastTypingSent !== true) return
        if (send({ type: 'typing', is_typing: false })) {
          lastTypingSent = false
          lastTypingAt = Date.now()
        }
        return
      }

      const now = Date.now()
      if (lastTypingSent === true && now - lastTypingAt < TYPING_THROTTLE_MS) {
        return
      }
      if (send({ type: 'typing', is_typing: true })) {
        lastTypingSent = true
        lastTypingAt = now
      }
    },
    sendRead() {
      send({ type: 'read' })
    },
    isStopped() {
      return terminal
    },
  }
}
