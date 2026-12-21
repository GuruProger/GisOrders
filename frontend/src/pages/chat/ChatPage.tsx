import { useQuery, useQueryClient } from '@tanstack/react-query'
import { format } from 'date-fns'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from 'react'
import { Link, useParams } from 'react-router'
import { fetchChat, markChatRead, sendMessage } from '@/api/chats'
import { ApiError } from '@/api/errors'
import { fetchOrder } from '@/api/orders'
import { qk } from '@/api/queryKeys'
import { getAccessToken } from '@/api/token'
import type { Message } from '@/api/types'
import { fetchUser } from '@/api/users'
import { useSession } from '@/features/auth/session'
import { formatDayLabel, groupMessagesByDay } from '@/features/chat/group'
import {
  clearPendingMessage,
  endFlush,
  getFlushRevision,
  getPendingMessage,
  isFlushInFlight,
  setPendingMessage,
  subscribePending,
  tryBeginFlush,
} from '@/features/chat/pending'
import {
  createChatSocket,
  type ChatSocket,
  type ChatSocketStopReason,
} from '@/features/chat/socket'
import { cn } from '@/shared/lib/cn'
import { useDocumentTitle } from '@/shared/lib/use-document-title'
import { Avatar } from '@/shared/ui/Avatar'
import { Button } from '@/shared/ui/Button'
import { EmptyState } from '@/shared/ui/EmptyState'
import { Skeleton } from '@/shared/ui/Skeleton'
import { Textarea } from '@/shared/ui/Textarea'

const NAME_STALE_MS = 5 * 60_000
const TYPING_TIMEOUT_MS = 3000
const MAX_TEXT_LENGTH = 2000
const NEAR_BOTTOM_PX = 80
/** Scrolled up further than this: offer the «Вниз» shortcut. */
const JUMP_TO_LATEST_PX = 300

/** Negative ids keep optimistic messages apart from server ids. */
let tempMessageId = 0

function nextTempMessageId(): number {
  tempMessageId -= 1
  return tempMessageId
}

function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404
}

/**
 * A failure that is not an HTTP response (offline, DNS, timeout). Such a
 * message is kept in the per-chat queue instead of being rolled back.
 */
function isConnectionFailure(error: unknown): boolean {
  return !(error instanceof ApiError)
}

/** The backend already localises its reasons, so they win over a generic text. */
function failureMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message.trim() ? error.message : fallback
}

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

/**
 * `matchMedia` is missing in jsdom, so the default is animation, matching the
 * CSS default. Readers who asked for less motion get an instant jump.
 */
function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia(REDUCED_MOTION_QUERY).matches
}

/** «Чат»: day-grouped timeline, optimistic sending and realtime updates. */
export function ChatPage() {
  const { id: rawId } = useParams()
  const id = Number(rawId)
  const validId = Number.isInteger(id) && id > 0

  const queryClient = useQueryClient()
  const user = useSession((state) => state.user)
  const myId = user?.id ?? null

  const [draft, setDraft] = useState('')
  const [extraMessages, setExtraMessages] = useState<Message[]>([])
  // The queue lives outside the component: it is keyed by chat id and has to
  // survive `/chats/1 → /chats/2` and a temporary unmount.
  const pending = useSyncExternalStore(
    subscribePending,
    () => getPendingMessage(id),
    () => null,
  )
  // Flush ownership is invisible to React; the revision makes a release
  // observable so a remounted instance can retry a retained message.
  const flushRevision = useSyncExternalStore(
    subscribePending,
    getFlushRevision,
    () => 0,
  )
  const [sendError, setSendError] = useState<string | null>(null)
  // `status` stays optimistically online to avoid a banner flash, while
  // `connected` only becomes true on the socket's first `auth.ok`; the queue
  // flush waits for that confirmed signal.
  const [status, setStatus] = useState<'online' | 'offline'>('online')
  const [connected, setConnected] = useState(false)
  const [connectionError, setConnectionError] = useState<string | null>(null)
  // Set when the socket stopped for good (no access / failed auth): the chat
  // can never be flushed again, so the composer has to be blocked.
  const [accessLost, setAccessLost] = useState<ChatSocketStopReason | null>(null)
  const [typing, setTyping] = useState(false)
  const [onlineSignal, setOnlineSignal] = useState(0)
  // Visibility of the «Вниз» shortcut. The scroll position itself lives in a
  // ref (`nearBottom`) because it drives autoscroll without re-rendering.
  const [showJumpToLatest, setShowJumpToLatest] = useState(false)

  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const nearBottom = useRef(true)
  const socketRef = useRef<ChatSocket | null>(null)
  const previousStatus = useRef<'online' | 'offline'>(status)
  const mountedRef = useRef(true)
  const currentChatId = useRef(id)
  currentChatId.current = id

  const query = useQuery({
    queryKey: qk.chats.detail(id),
    queryFn: () => fetchChat(id),
    enabled: validId,
  })

  const chat = query.data
  const orderId = chat === undefined ? null : chat.order_id
  // While the session is restored without a profile (`user === null`) the own
  // side of the conversation is unknown: falling back to `customer_id` would
  // show the user's own name as the opponent. Keep it neutral until the
  // profile arrives.
  const opponentId =
    chat === undefined || myId === null
      ? null
      : chat.customer_id === myId
        ? chat.executor_id
        : chat.customer_id

  const nameQuery = useQuery({
    queryKey: qk.users.detail(opponentId ?? 0),
    queryFn: () => fetchUser(opponentId as number),
    enabled: opponentId !== null,
    staleTime: NAME_STALE_MS,
  })

  // The chat payload carries only `order_id`; the order title labels the
  // conversation and links to the order card.
  const orderQuery = useQuery({
    queryKey: qk.orders.detail(orderId ?? 0),
    queryFn: () => fetchOrder(orderId as number),
    enabled: orderId !== null,
    staleTime: NAME_STALE_MS,
  })

  const name =
    nameQuery.data?.username ?? (opponentId === null ? null : `Пользователь #${opponentId}`)

  useDocumentTitle(name ? `${name} — GisOrders` : 'Чат — GisOrders')

  const messages = useMemo(() => {
    const seen = new Set<number>()
    const merged: Message[] = []
    const queued = pending === null ? [] : [pending]
    for (const message of [...(query.data?.messages ?? []), ...extraMessages, ...queued]) {
      if (seen.has(message.id)) continue
      seen.add(message.id)
      merged.push(message)
    }
    return merged
  }, [query.data?.messages, extraMessages, pending])

  const groups = useMemo(() => groupMessagesByDay(messages), [messages])

  const markRead = useCallback(async () => {
    try {
      await markChatRead(id)
    } catch {
      return
    }
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: qk.chats.detail(id) }),
      queryClient.invalidateQueries({ queryKey: qk.chats.unread() }),
      queryClient.invalidateQueries({ queryKey: qk.chats.list() }),
    ])
  }, [id, queryClient])

  const showTyping = useCallback(() => {
    setTyping(true)
    if (typingTimer.current !== null) clearTimeout(typingTimer.current)
    typingTimer.current = setTimeout(() => {
      typingTimer.current = null
      setTyping(false)
    }, TYPING_TIMEOUT_MS)
  }, [])

  const hideTyping = useCallback(() => {
    if (typingTimer.current !== null) {
      clearTimeout(typingTimer.current)
      typingTimer.current = null
    }
    setTyping(false)
  }, [])

  /**
   * Returns a failed message to the composer. Only an empty draft is filled:
   * text the user has already started typing is never overwritten.
   */
  const restoreDraft = useCallback((text: string) => {
    setDraft((current) => (current.trim() === '' ? text : current))
  }, [])

  // Async continuations (POST/flush) must never touch state after unmount.
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // `/chats/1` → `/chats/2` reuses this component, so every piece of transient
  // state has to be dropped when the conversation id changes.
  useEffect(() => {
    setDraft('')
    setExtraMessages([])
    setSendError(null)
    setConnectionError(null)
    setAccessLost(null)
    setConnected(false)
    setTyping(false)
    setShowJumpToLatest(false)
    nearBottom.current = true
    if (typingTimer.current !== null) {
      clearTimeout(typingTimer.current)
      typingTimer.current = null
    }
  }, [id])

  // Mark everything read whenever the chat opens.
  useEffect(() => {
    if (!validId) return
    void markRead()
  }, [validId, markRead])

  useEffect(
    () => () => {
      if (typingTimer.current !== null) clearTimeout(typingTimer.current)
    },
    [],
  )

  useEffect(() => {
    if (!validId) return

    // Every callback of this socket belongs to this mount: after cleanup it
    // must not update state (React 19 ignores unmounted updates silently).
    let active = true

    const socket = createChatSocket({
      chatId: id,
      getToken: getAccessToken,
      onStatus: (next) => {
        if (!active) return
        setStatus(next)
        setConnected(next === 'online')
      },
      onError: (message) => {
        if (!active) return
        setConnectionError(message)
      },
      onStopped: (reason) => {
        if (!active) return
        setAccessLost(reason)
      },
      onEvent: (event) => {
        if (!active) return
        if (event.type === 'message.created') {
          const incoming = event.message
          setExtraMessages((current) =>
            current.some((message) => message.id === incoming.id)
              ? current
              : [...current, incoming],
          )

          const viewer = useSession.getState().user
          if (viewer === null || incoming.sender_id !== viewer.id) {
            if (document.visibilityState !== 'hidden') void markRead()
            void queryClient.invalidateQueries({ queryKey: qk.chats.unread() })
            void queryClient.invalidateQueries({ queryKey: qk.chats.list() })
          }
          return
        }

        if (event.type === 'typing') {
          const viewer = useSession.getState().user
          if (viewer !== null && event.user_id === viewer.id) return
          if (event.is_typing) showTyping()
          else hideTyping()
          return
        }

        // The other participant read our messages.
        const viewer = useSession.getState().user
        if (viewer !== null && event.user_id === viewer.id) return
        void queryClient.invalidateQueries({ queryKey: qk.chats.detail(id) })
        void queryClient.invalidateQueries({ queryKey: qk.chats.unread() })
        void queryClient.invalidateQueries({ queryKey: qk.chats.list() })
      },
    })

    socketRef.current = socket
    return () => {
      active = false
      socket.close()
      socketRef.current = null
    }
  }, [id, validId, markRead, queryClient, showTyping, hideTyping])

  // A reconnect can miss messages: refetch the conversation and the counters
  // as soon as the socket transitions offline → online.
  useEffect(() => {
    const previous = previousStatus.current
    previousStatus.current = status
    if (status !== 'online' || previous !== 'offline') return

    void Promise.all([
      queryClient.invalidateQueries({ queryKey: qk.chats.detail(id) }),
      queryClient.invalidateQueries({ queryKey: qk.chats.unread() }),
      queryClient.invalidateQueries({ queryKey: qk.chats.list() }),
    ])
  }, [status, id, queryClient])

  // The browser `online` event is a second signal that the missed messages and
  // the queued one have to be retried even when the socket is still closed.
  useEffect(() => {
    function handleOnline(): void {
      if (!validId) return
      setOnlineSignal((current) => current + 1)
      // Do not wait for the socket's backoff timer when the browser already
      // knows the network is back.
      socketRef.current?.reconnectNow()
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: qk.chats.detail(id) }),
        queryClient.invalidateQueries({ queryKey: qk.chats.unread() }),
        queryClient.invalidateQueries({ queryKey: qk.chats.list() }),
      ])
    }

    window.addEventListener('online', handleOnline)
    return () => window.removeEventListener('online', handleOnline)
  }, [id, validId, queryClient])

  // Flush the queued message of the current chat once the socket has confirmed
  // the connection. Ownership lives in `pending.ts`, so a remount cannot start
  // a second POST for the same message. `flushRevision` re-runs this effect
  // when the owning instance releases the reservation without the queue
  // changing (e.g. its POST failed after it unmounted), so the mounted
  // instance retries instead of leaving the bubble stuck on «Отправляется…».
  // The request uses the message's own chat id so a late navigation can never
  // send it to another conversation.
  useEffect(() => {
    if (!connected || pending === null) return
    const queued = pending
    const chatId = queued.chat_id
    if (!tryBeginFlush(chatId, queued.id)) return

    void (async () => {
      try {
        const saved = await sendMessage(chatId, queued.text)
        // The message really left: drop the queue entry even when this
        // instance is gone, otherwise a remount would POST it again.
        clearPendingMessage(chatId, queued.id)
        void queryClient.invalidateQueries({ queryKey: qk.chats.detail(chatId) })
        void queryClient.invalidateQueries({ queryKey: qk.chats.list() })
        void queryClient.invalidateQueries({ queryKey: qk.chats.unread() })
        if (!mountedRef.current || currentChatId.current !== chatId) return
        setExtraMessages((current) => [
          ...current.filter((message) => message.id !== queued.id),
          saved,
        ])
      } catch (error) {
        // A failure after unmount must leave the message queued: the instance
        // that owned the POST can no longer show an error or a rollback.
        if (!mountedRef.current || currentChatId.current !== chatId) return
        // While the chat is open a failed flush must never wedge the
        // composer: roll it back, hand the text back and let the user send
        // again. While another chat is open the message stays queued for its
        // own conversation.
        clearPendingMessage(chatId, queued.id)
        setExtraMessages((current) => current.filter((message) => message.id !== queued.id))
        restoreDraft(queued.text)
        setSendError(failureMessage(error, 'Не удалось отправить'))
      } finally {
        endFlush(chatId, queued.id)
      }
    })()
  }, [connected, pending, flushRevision, onlineSignal, queryClient, restoreDraft])

  // Access is gone for good: a queued message can never flush, so it must not
  // stay stuck on «Ждёт связи». Hand its text back to the composer instead of
  // dropping it silently.
  useEffect(() => {
    if (accessLost === null || pending === null) return
    clearPendingMessage(pending.chat_id, pending.id)
    setExtraMessages((current) => current.filter((message) => message.id !== pending.id))
    restoreDraft(pending.text)
  }, [accessLost, pending, restoreDraft])

  // Keep the view pinned to the newest message only for readers already there.
  useEffect(() => {
    const element = listRef.current
    if (element && nearBottom.current) {
      element.scrollTop = element.scrollHeight
      setShowJumpToLatest(false)
    }
  }, [messages.length])

  // On first load the flex layout may settle after the messages render, so pin
  // to the newest message once more on the next frame. Never yank the view if
  // the reader already scrolled while the frame was pending.
  const initialScrollFor = useRef<number | null>(null)
  const userScrolled = useRef(false)
  useEffect(() => {
    userScrolled.current = false
  }, [id])
  useEffect(() => {
    if (messages.length === 0 || initialScrollFor.current === id) return
    const element = listRef.current
    if (!element) return
    initialScrollFor.current = id

    const scroll = () => {
      if (userScrolled.current) return
      element.scrollTop = element.scrollHeight
      nearBottom.current = true
      setShowJumpToLatest(false)
    }

    if (typeof requestAnimationFrame !== 'function') {
      scroll()
      return
    }
    const frame = requestAnimationFrame(scroll)
    return () => cancelAnimationFrame(frame)
  }, [id, messages.length])

  function handleScroll(): void {
    userScrolled.current = true
    const element = listRef.current
    if (!element) return
    const distanceToBottom = element.scrollHeight - element.scrollTop - element.clientHeight
    nearBottom.current = distanceToBottom < NEAR_BOTTOM_PX
    setShowJumpToLatest(distanceToBottom > JUMP_TO_LATEST_PX)
  }

  /** Smoothly returns to the newest message and hides the shortcut at once. */
  function jumpToLatest(): void {
    const element = listRef.current
    if (!element) return
    nearBottom.current = true
    setShowJumpToLatest(false)

    // `scrollTo` is missing in older engines and in jsdom; scrolling by
    // assignment keeps the shortcut working without smooth animation there.
    if (typeof element.scrollTo === 'function') {
      element.scrollTo({
        top: element.scrollHeight,
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      })
    } else {
      element.scrollTop = element.scrollHeight
    }
  }

  const canSend =
    pending === null &&
    accessLost === null &&
    draft.trim().length > 0 &&
    draft.length <= MAX_TEXT_LENGTH

  async function submit(): Promise<void> {
    if (!canSend) return

    const chatId = id
    const text = draft
    const temporary: Message = {
      id: nextTempMessageId(),
      chat_id: chatId,
      sender_id: myId ?? 0,
      text,
      is_read: false,
      created_at: new Date().toISOString(),
    }

    setDraft('')
    setSendError(null)
    // Sending clears the peer's «печатает…» immediately.
    socketRef.current?.sendTyping(false)

    // Offline: keep the single message until the socket comes back instead of
    // losing it (spec 7.6). The queue is keyed by the chat it was written in.
    if (status === 'offline') {
      setPendingMessage(chatId, temporary)
      return
    }

    setExtraMessages((current) => [...current, temporary])

    try {
      const saved = await sendMessage(chatId, text)
      // A late success must refresh the conversation even when its component
      // is already gone, so returning to it shows the sent message.
      void queryClient.invalidateQueries({ queryKey: qk.chats.detail(chatId) })
      void queryClient.invalidateQueries({ queryKey: qk.chats.list() })
      void queryClient.invalidateQueries({ queryKey: qk.chats.unread() })
      if (!mountedRef.current || currentChatId.current !== chatId) return
      setExtraMessages((current) => [
        ...current.filter((message) => message.id !== temporary.id),
        saved,
      ])
    } catch (error) {
      if (!mountedRef.current || currentChatId.current !== chatId) {
        // The user already left: keep the message queued for its own chat
        // instead of dropping it silently. Reopening that chat retries the
        // POST and, if it fails again, shows the error there.
        setPendingMessage(chatId, temporary)
        return
      }
      setExtraMessages((current) => current.filter((message) => message.id !== temporary.id))
      if (isConnectionFailure(error)) {
        // The HTTP call failed because the network went away: queue it.
        setPendingMessage(chatId, temporary)
        return
      }
      // The server rejected the message: give the text back (unless the user
      // is already writing something new) and show the backend's reason.
      restoreDraft(text)
      setSendError(failureMessage(error, 'Не удалось отправить'))
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void submit()
    }
  }

  if (!validId || isNotFound(query.error)) {
    return (
      <EmptyState
        title="Чат не найден"
        description="Возможно, ссылка устарела или переписка закрыта."
        action={
          <Link
            to="/chats"
            className="inline-flex min-h-11 items-center text-sm font-medium text-moss-600 hover:underline focus-visible:ring-2 focus-visible:ring-leaf-500 focus-visible:outline-none"
          >
            К чатам
          </Link>
        }
      />
    )
  }

  if (chat === undefined) {
    if (query.isLoading) {
      return (
        <section className="mx-auto flex h-[calc(100dvh-9.5rem)] w-full max-w-3xl flex-col gap-3 pb-2 lg:h-[calc(100dvh-11rem)]">
          <Skeleton className="h-12 w-2/3" />
          <div className="flex min-h-0 flex-1 flex-col gap-4 rounded-xl border border-line bg-surface p-3">
            <div className="flex justify-start">
              <Skeleton rounded={false} className="h-16 w-3/5 rounded-2xl" />
            </div>
            <div className="flex justify-end">
              <Skeleton rounded={false} className="h-12 w-1/2 rounded-2xl" />
            </div>
            <div className="flex justify-start">
              <Skeleton rounded={false} className="h-20 w-2/3 rounded-2xl" />
            </div>
          </div>
          <Skeleton className="h-11 w-full" />
        </section>
      )
    }

    return (
      <EmptyState
        title="Не удалось загрузить чат"
        description="Проверьте соединение и попробуйте ещё раз."
        action={<Button onClick={() => void query.refetch()}>Повторить</Button>}
      />
    )
  }

  return (
    <section className="mx-auto flex h-[calc(100dvh-9.5rem)] w-full max-w-3xl flex-col gap-3 pb-2 lg:h-[calc(100dvh-11rem)]">
      <header className="flex flex-col gap-2 border-b border-line pb-3">
        <Link
          to="/chats"
          className="inline-flex min-h-11 items-center text-sm font-medium text-moss-600 hover:underline focus-visible:ring-2 focus-visible:ring-leaf-500 focus-visible:outline-none"
        >
          ← К чатам
        </Link>

        <div className="flex items-center gap-3" aria-busy={myId === null ? 'true' : undefined}>
          <Avatar name={name} className="size-10" />
          <div className="min-w-0">
            <h1 className="truncate text-xl font-semibold text-forest-900">
              {name ?? 'Собеседник'}
            </h1>
            <Link
              to={`/orders/${chat.order_id}`}
              className="inline-flex min-h-11 items-center text-sm text-moss-600 hover:underline focus-visible:ring-2 focus-visible:ring-leaf-500 focus-visible:outline-none"
            >
              {orderQuery.data ? orderQuery.data.title : 'К заказу'}
            </Link>
          </div>
        </div>
      </header>

      {myId === null ? (
        <p
          role="status"
          className="rounded-xl bg-sage-100 px-3 py-2 text-sm text-muted-strong"
        >
          Загружаем профиль…
        </p>
      ) : null}

      {accessLost !== null ? (
        <>
          <p
            role="alert"
            className="rounded-xl bg-terracotta-50 px-3 py-2 text-sm text-terracotta-600"
          >
            {connectionError ?? 'Нет доступа к чату'}
          </p>
          <p
            id="chat-access-note"
            role="status"
            className="rounded-xl bg-terracotta-50 px-3 py-2 text-sm text-terracotta-600"
          >
            Отправка сообщений недоступна: переписка закрыта или доступ к ней отозван.
          </p>
        </>
      ) : connectionError ? (
        <p
          role="alert"
          className="rounded-xl bg-terracotta-50 px-3 py-2 text-sm text-terracotta-600"
        >
          {connectionError}
        </p>
      ) : status === 'offline' ? (
        <p
          role="status"
          className="rounded-xl bg-sage-100 px-3 py-2 text-sm text-muted-strong"
        >
          Нет связи, переподключаемся
        </p>
      ) : null}

      {query.isError ? (
        <p
          role="alert"
          className="rounded-xl bg-terracotta-50 px-3 py-2 text-sm text-terracotta-600"
        >
          Не удалось обновить чат. Показаны сохранённые сообщения.
        </p>
      ) : null}

      {/* Hidden marker so e2e tests can assert the WebSocket is connected. */}
      {connected && (
        <span data-testid="ws-connected" hidden>{'online'}</span>
      )}

      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={listRef}
          onScroll={handleScroll}
          data-testid="chat-messages"
          role="log"
          aria-live="polite"
          aria-relevant="additions"
          aria-label="Сообщения чата"
          className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto rounded-xl border border-line bg-surface p-3 [scrollbar-color:var(--color-line)_transparent] [scrollbar-width:thin] [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-line [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar]:w-1.5"
        >
          {messages.length === 0 ? (
            <p className="m-auto py-8 text-center text-sm text-muted-strong">Сообщений пока нет</p>
          ) : (
            groups.map((group, index) => (
              <div key={`${group.day}-${index}`} className="flex flex-col gap-2">
                <div className="flex justify-center">
                  <span className="rounded-full bg-sage-100 px-3 py-1 text-xs font-medium text-muted-strong">
                    {formatDayLabel(group.day)}
                  </span>
                </div>

                <ul className="flex flex-col gap-2">
                  {group.messages.map((message) => {
                    // Without the own profile the sender side is unknown: do
                    // not claim a bubble is "ours" until it loads.
                    const own = myId !== null && message.sender_id === myId
                    const awaiting = pending?.id === message.id
                    const flushing =
                      awaiting &&
                      pending !== null &&
                      isFlushInFlight(pending.chat_id, pending.id)

                    return (
                      <li
                        key={message.id}
                        className={cn('flex', own ? 'justify-end' : 'justify-start')}
                      >
                        <div
                          data-own={own ? 'true' : 'false'}
                          data-pending={awaiting ? 'true' : 'false'}
                          data-flushing={flushing ? 'true' : 'false'}
                          className={cn(
                            'max-w-[80%] rounded-2xl px-3 py-2 text-sm whitespace-pre-line',
                            own
                              ? 'bg-moss-600 text-white'
                              : 'border border-line bg-card text-forest-900',
                            awaiting && 'opacity-70',
                          )}
                        >
                          <p>{message.text}</p>
                          <p
                            className={cn(
                              'mt-1 text-[11px]',
                              own ? 'text-sage-100' : 'text-muted',
                            )}
                          >
                            {format(new Date(message.created_at), 'HH:mm')}
                            {awaiting
                              ? flushing
                                ? ' · Отправляется…'
                                : ' · Ждёт связи'
                              : null}
                          </p>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </div>
            ))
          )}
        </div>

        {showJumpToLatest ? (
          <button
            type="button"
            aria-label="К последнему сообщению"
            onClick={jumpToLatest}
            className="absolute right-3 bottom-3 z-10 inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-card px-3 text-sm font-medium text-moss-600 shadow-md transition-colors hover:bg-sage-100 focus-visible:ring-2 focus-visible:ring-leaf-500 focus-visible:outline-none"
          >
            <span aria-hidden="true">↓</span>
            Вниз
          </button>
        ) : null}
      </div>

      {typing ? (
        <p aria-live="polite" className="text-sm text-muted-strong">
          печатает…
        </p>
      ) : null}

      {sendError ? (
        <p id="chat-send-error" role="alert" className="text-sm text-terracotta-600">
          {sendError}
        </p>
      ) : null}

      <form
        className="flex items-end gap-2"
        aria-label="Новое сообщение"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <Textarea
          aria-label="Сообщение"
          aria-invalid={sendError ? true : undefined}
          aria-describedby={
            [
              sendError ? 'chat-send-error' : null,
              accessLost !== null ? 'chat-access-note' : null,
            ]
              .filter((value): value is string => value !== null)
              .join(' ') || undefined
          }
          rows={1}
          value={draft}
          disabled={accessLost !== null}
          placeholder={accessLost !== null ? 'Отправка недоступна' : 'Напишите сообщение…'}
          className="min-h-11 resize-none"
          onChange={(event) => {
            const value = event.target.value
            setDraft(value)
            setSendError(null)
            socketRef.current?.sendTyping(value.trim().length > 0)
          }}
          onKeyDown={handleKeyDown}
        />
        <Button
          type="submit"
          aria-label="Отправить"
          className="size-11 shrink-0"
          disabled={!canSend}
        >
          <span aria-hidden="true">→</span>
        </Button>
      </form>
    </section>
  )
}
