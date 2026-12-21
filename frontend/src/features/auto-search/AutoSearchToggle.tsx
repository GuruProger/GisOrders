import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState } from 'react'
import { qk } from '@/api/queryKeys'
import {
  deleteAutoSearch,
  fetchAutoSearch,
  saveAutoSearch,
  type AutoSearch,
  type AutoSearchInput,
} from '@/api/users'
import { mutationErrorMessage } from '@/features/auth/api'
import {
  enablePushSubscription,
  type PushEnableStatus,
} from '@/features/notifications/push'
import { useRoleMode } from '@/features/switch-role/model'
import { cn } from '@/shared/lib/cn'

export interface AutoSearchToggleProps {
  point: { lat: number; lon: number } | null
  radiusKm: number
  className?: string
}

const AUTO_SEARCH_KEY = qk.users.autoSearch()

type PushErrorStatus = Exclude<PushEnableStatus, 'subscribed'>

const PUSH_ERROR_MESSAGES: Record<PushErrorStatus, string> = {
  denied: 'Разрешите уведомления в браузере',
  unsupported: 'Браузер не поддерживает уведомления',
  unconfigured: 'Уведомления не настроены',
  failed: 'Не удалось включить уведомления',
}

/** Only these outcomes can change on a retry; the rest need configuration. */
const PUSH_RETRYABLE: ReadonlySet<PushErrorStatus> = new Set<PushErrorStatus>([
  'denied',
  'failed',
])

const NO_POINT_HINT = 'Укажите точку поиска, чтобы включить автопоиск'
const LOAD_ERROR_MESSAGE = 'Не удалось загрузить автопоиск'
const SYNC_ERROR_MESSAGE = 'Не удалось обновить область автопоиска'
const ENABLE_ERROR_MESSAGE = 'Не удалось включить автопоиск'
const DISABLE_ERROR_MESSAGE = 'Не удалось выключить автопоиск'
const PERMISSION_HINT =
  'Включите уведомления для этого сайта в настройках браузера и повторите попытку.'
const RETRY_LABEL = 'Повторить'
const SYNC_RETRY_LABEL = 'Повторить обновление области'
const PUSH_RETRY_LABEL = 'Повторить включение автопоиска'
const ENABLED_STATUS = 'Автопоиск включён'
const DISABLED_STATUS = 'Автопоиск выключен'

const MIN_RADIUS_KM = 1
const MAX_RADIUS_KM = 50
const DEFAULT_RADIUS_KM = 10

function sameTarget(saved: AutoSearchInput, target: AutoSearchInput): boolean {
  return (
    saved.lat === target.lat &&
    saved.lon === target.lon &&
    saved.radius_km === target.radius_km
  )
}

function normalizeRadius(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_RADIUS_KM
  return Math.min(MAX_RADIUS_KM, Math.max(MIN_RADIUS_KM, Math.round(value)))
}

/**
 * Executor-only switch that stores the auto-search area on the backend and
 * ensures the browser is subscribed to Web Push before enabling it.
 *
 * The same component renders on the feed and on the map so the control and its
 * feedback stay identical between pages. All feedback is inline (persistent,
 * screen-reader reachable) instead of short toasts that overlap order cards.
 */
export function AutoSearchToggle(props: AutoSearchToggleProps) {
  const [mode] = useRoleMode()
  if (mode !== 'executor') return null
  return <ExecutorAutoSearchToggle {...props} />
}

function ExecutorAutoSearchToggle({ point, radiusKm, className }: AutoSearchToggleProps) {
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: AUTO_SEARCH_KEY,
    queryFn: fetchAutoSearch,
  })
  const saved = query.data ?? null
  const enabled = saved?.enabled === true
  const [enabling, setEnabling] = useState(false)
  const [syncing, setSyncing] = useState(false)
  // Persistent, actionable feedback. A toast disappears after 4 s and cannot
  // be read again, so permission and sync failures stay on screen until fixed.
  const [pushError, setPushError] = useState<PushErrorStatus | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [failedSync, setFailedSync] = useState<AutoSearchInput | null>(null)
  const [recentlyDisabled, setRecentlyDisabled] = useState(false)

  const hintId = useId()
  const pushErrorId = useId()

  const pointRef = useRef(point)
  pointRef.current = point
  const radiusRef = useRef(radiusKm)
  radiusRef.current = radiusKm

  // The feed and the map fall back to their default radius when the URL has no
  // `radius` param. Remember the value the toggle mounted with so navigating
  // between pages does not silently overwrite the saved auto-search radius.
  const initialRadiusRef = useRef(radiusKm)
  const radiusChangedRef = useRef(false)
  if (radiusKm !== initialRadiusRef.current) radiusChangedRef.current = true

  const actionInFlightRef = useRef(false)
  const syncInFlightRef = useRef(false)

  const saveMutation = useMutation({
    mutationFn: saveAutoSearch,
    onSuccess: (next) => {
      queryClient.setQueryData(AUTO_SEARCH_KEY, next)
    },
  })

  const deleteMutation = useMutation({
    mutationFn: () => deleteAutoSearch(),
    onSuccess: () => {
      queryClient.setQueryData(AUTO_SEARCH_KEY, null)
    },
  })

  function currentSaved(): AutoSearch | null {
    return queryClient.getQueryData<AutoSearch | null>(AUTO_SEARCH_KEY) ?? null
  }

  function buildTarget(radius: number): AutoSearchInput | null {
    const currentPoint = pointRef.current
    if (!currentPoint) return null
    return {
      lat: currentPoint.lat,
      lon: currentPoint.lon,
      radius_km: normalizeRadius(radius),
    }
  }

  function syncTarget(): AutoSearchInput | null {
    const current = currentSaved()
    if (current?.enabled !== true) return null
    const radius = radiusChangedRef.current ? radiusRef.current : current.radius_km
    return buildTarget(radius)
  }

  async function runSync(target: AutoSearchInput): Promise<void> {
    if (syncInFlightRef.current || actionInFlightRef.current) return
    syncInFlightRef.current = true
    setSyncing(true)
    try {
      const next = await saveAutoSearch(target)
      queryClient.setQueryData(AUTO_SEARCH_KEY, next)
      setFailedSync(null)
    } catch {
      // Keep the target that failed so the user can retry exactly that area
      // instead of losing the attempt. Remounting the toggle (feed <-> map)
      // retries automatically because `maybeSync` compares against the server.
      setFailedSync(target)
    } finally {
      syncInFlightRef.current = false
      setSyncing(false)

      // If the point or radius moved while the request was in flight, send the
      // latest values as well; a failure for an unchanged target is not retried.
      const latest = syncTarget()
      const current = currentSaved()
      if (
        !actionInFlightRef.current &&
        latest &&
        current?.enabled === true &&
        !sameTarget(current, latest) &&
        !sameTarget(latest, target)
      ) {
        void runSync(latest)
      }
    }
  }

  function maybeSync(): void {
    if (syncInFlightRef.current || actionInFlightRef.current) return
    const current = currentSaved()
    if (current?.enabled !== true) return
    const target = syncTarget()
    if (!target || sameTarget(current, target)) return
    void runSync(target)
  }

  useEffect(() => {
    maybeSync()
    // Numeric fields are compared so a fresh point object with the same
    // coordinates does not trigger a redundant PUT.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved, point?.lat, point?.lon, radiusKm])

  async function retrySync(): Promise<void> {
    const target = failedSync
    if (!target) return
    setFailedSync(null)
    await runSync(target)
  }

  async function toggle(): Promise<void> {
    if (actionInFlightRef.current || syncInFlightRef.current) return
    if (query.isPending || query.isFetching || query.isError) return

    if (enabled) {
      actionInFlightRef.current = true
      setActionError(null)
      try {
        await deleteMutation.mutateAsync()
        setRecentlyDisabled(true)
        setFailedSync(null)
      } catch (error) {
        setActionError(
          mutationErrorMessage(error, DISABLE_ERROR_MESSAGE) ?? DISABLE_ERROR_MESSAGE,
        )
      } finally {
        actionInFlightRef.current = false
        maybeSync()
      }
      return
    }

    actionInFlightRef.current = true
    setEnabling(true)
    setPushError(null)
    setActionError(null)
    try {
      // Must run inside the click gesture so the browser shows its permission
      // prompt; a failed push setup must not enable auto-search.
      const status = await enablePushSubscription()
      if (status !== 'subscribed') {
        setPushError(status)
        return
      }

      const target = buildTarget(radiusRef.current)
      if (!target) return
      await saveMutation.mutateAsync(target)
      setRecentlyDisabled(false)
      setFailedSync(null)
    } catch (error) {
      setActionError(
        mutationErrorMessage(error, ENABLE_ERROR_MESSAGE) ?? ENABLE_ERROR_MESSAGE,
      )
    } finally {
      actionInFlightRef.current = false
      setEnabling(false)
      maybeSync()
    }
  }

  const pending = enabling || syncing || saveMutation.isPending || deleteMutation.isPending
  const needsPoint = !enabled && point === null
  const loading = query.isPending || query.isFetching
  const disabled = loading || query.isError || pending || needsPoint
  const statusText = enabled
    ? ENABLED_STATUS
    : recentlyDisabled
      ? DISABLED_STATUS
      : null
  const describedBy =
    [needsPoint ? hintId : null, pushError ? pushErrorId : null]
      .filter(Boolean)
      .join(' ') || undefined

  return (
    <div className="inline-flex min-w-0 flex-col items-start gap-1.5">
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-busy={pending || loading ? 'true' : undefined}
        aria-describedby={describedBy}
        disabled={disabled}
        onClick={() => void toggle()}
        className={cn(
          'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-line bg-card px-4 text-base font-medium text-moss-600 transition-colors hover:bg-sage-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-leaf-500 disabled:pointer-events-none disabled:opacity-60',
          className,
        )}
      >
        <span className="leading-tight">Автопоиск</span>
        <span
          aria-hidden="true"
          className={cn(
            'relative inline-block h-5 w-9 shrink-0 rounded-full transition-colors',
            enabled ? 'bg-moss-600' : 'bg-line',
          )}
        >
          <span
            className={cn(
              'absolute top-0.5 left-0.5 size-4 rounded-full bg-white shadow transition-transform',
              enabled ? 'translate-x-4' : 'translate-x-0',
            )}
          />
        </span>
      </button>

      {needsPoint && (
        <p
          id={hintId}
          className="max-w-56 rounded-lg bg-card/95 px-2 py-1 text-sm text-muted-strong shadow-sm"
        >
          {NO_POINT_HINT}
        </p>
      )}

      {statusText && (
        <p
          role="status"
          className="rounded-lg bg-card/95 px-2 py-1 text-sm font-medium text-moss-600 shadow-sm"
        >
          {statusText}
        </p>
      )}

      {pushError && (
        <div
          id={pushErrorId}
          role="alert"
          className="flex max-w-56 flex-col items-start gap-1 rounded-xl bg-terracotta-50 px-3 py-2 text-sm text-terracotta-600"
        >
          <p className="font-medium">{PUSH_ERROR_MESSAGES[pushError]}</p>
          {pushError === 'denied' && <p>{PERMISSION_HINT}</p>}
          {PUSH_RETRYABLE.has(pushError) && (
            <button
              type="button"
              aria-label={PUSH_RETRY_LABEL}
              disabled={pending}
              onClick={() => void toggle()}
              className="rounded-lg py-1 font-semibold underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-leaf-500 disabled:opacity-60"
            >
              {RETRY_LABEL}
            </button>
          )}
        </div>
      )}

      {actionError && (
        <p
          role="alert"
          className="max-w-56 rounded-lg bg-terracotta-50 px-2 py-1 text-sm text-terracotta-600"
        >
          {actionError}
        </p>
      )}

      {failedSync && (
        <div
          role="alert"
          className="flex max-w-56 flex-col items-start gap-1 rounded-xl bg-terracotta-50 px-3 py-2 text-sm text-terracotta-600"
        >
          <p className="font-medium">{SYNC_ERROR_MESSAGE}</p>
          <button
            type="button"
            aria-label={SYNC_RETRY_LABEL}
            disabled={pending}
            onClick={() => void retrySync()}
            className="rounded-lg py-1 font-semibold underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-leaf-500 disabled:opacity-60"
          >
            {RETRY_LABEL}
          </button>
        </div>
      )}

      {query.isError && (
        <div className="flex max-w-56 items-center gap-2 text-sm text-terracotta-600">
          <span>{LOAD_ERROR_MESSAGE}</span>
          <button
            type="button"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
            className="rounded-lg px-2 py-1 font-semibold underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-leaf-500 disabled:opacity-60"
          >
            {RETRY_LABEL}
          </button>
        </div>
      )}
    </div>
  )
}
