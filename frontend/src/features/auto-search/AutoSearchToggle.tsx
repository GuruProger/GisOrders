import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { qk } from '@/api/queryKeys'
import {
  deleteAutoSearch,
  fetchAutoSearch,
  saveAutoSearch,
  type AutoSearch,
  type AutoSearchInput,
} from '@/api/users'
import { useToast } from '@/app/providers'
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

const PUSH_ERROR_MESSAGES: Record<Exclude<PushEnableStatus, 'subscribed'>, string> = {
  denied: 'Разрешите уведомления в браузере',
  unsupported: 'Браузер не поддерживает уведомления',
  unconfigured: 'Уведомления не настроены',
  failed: 'Не удалось включить уведомления',
}

const NO_POINT_HINT = 'Укажите точку поиска, чтобы включить автопоиск'
const LOAD_ERROR_MESSAGE = 'Не удалось загрузить автопоиск'
const SYNC_ERROR_MESSAGE = 'Не удалось обновить область автопоиска'
const RETRY_LABEL = 'Повторить'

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
 */
export function AutoSearchToggle(props: AutoSearchToggleProps) {
  const [mode] = useRoleMode()
  if (mode !== 'executor') return null
  return <ExecutorAutoSearchToggle {...props} />
}

function ExecutorAutoSearchToggle({ point, radiusKm, className }: AutoSearchToggleProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: AUTO_SEARCH_KEY,
    queryFn: fetchAutoSearch,
  })
  const saved = query.data ?? null
  const enabled = saved?.enabled === true
  const [enabling, setEnabling] = useState(false)
  const [syncing, setSyncing] = useState(false)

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
    } catch {
      toast.show(SYNC_ERROR_MESSAGE)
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

  async function toggle(): Promise<void> {
    if (actionInFlightRef.current || syncInFlightRef.current) return
    if (query.isPending || query.isFetching || query.isError) return

    if (enabled) {
      actionInFlightRef.current = true
      try {
        await deleteMutation.mutateAsync()
        toast.show('Автопоиск выключен')
      } catch (error) {
        toast.show(
          mutationErrorMessage(error, 'Не удалось выключить автопоиск') ??
            'Не удалось выключить автопоиск',
        )
      } finally {
        actionInFlightRef.current = false
        maybeSync()
      }
      return
    }

    actionInFlightRef.current = true
    setEnabling(true)
    try {
      // Must run inside the click gesture so the browser shows its permission
      // prompt; a failed push setup must not enable auto-search.
      const status = await enablePushSubscription()
      if (status !== 'subscribed') {
        toast.show(PUSH_ERROR_MESSAGES[status])
        return
      }

      const target = buildTarget(radiusRef.current)
      if (!target) return
      await saveMutation.mutateAsync(target)
      toast.show('Автопоиск включён')
    } catch (error) {
      toast.show(
        mutationErrorMessage(error, 'Не удалось включить автопоиск') ??
          'Не удалось включить автопоиск',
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

  return (
    <>
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-busy={pending || loading ? 'true' : undefined}
        disabled={disabled}
        title={needsPoint ? NO_POINT_HINT : undefined}
        onClick={() => void toggle()}
        className={cn(
          'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-base font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-leaf-500 disabled:pointer-events-none disabled:opacity-60',
          enabled
            ? 'bg-moss-600 text-white hover:bg-leaf-500'
            : 'bg-sage-100 text-moss-600 hover:bg-mint-300',
          className,
        )}
      >
        <span className="leading-tight">Автопоиск</span>
      </button>
      {query.isError && (
        <div className="flex items-center gap-2 text-sm text-terracotta-600">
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
    </>
  )
}
