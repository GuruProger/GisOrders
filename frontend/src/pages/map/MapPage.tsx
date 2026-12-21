import { useInfiniteQuery } from '@tanstack/react-query'
import { useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { fetchAvailableOrders, FEED_PAGE_SIZE } from '@/api/orders'
import { qk } from '@/api/queryKeys'
import type { FeedFilters, Order } from '@/api/types'
import type { Point } from '@/entities/order/lib/distance'
import { AutoSearchToggle } from '@/features/auto-search/AutoSearchToggle'
import { ProposalDialog } from '@/features/create-proposal/ProposalDialog'
import { useProposalCreatedToast } from '@/features/create-proposal/useProposalCreatedToast'
import {
  DEFAULT_FILTERS,
  isMaxRadius,
  nextRadius,
  parseFilters,
  toSearchParams,
} from '@/features/filters/model'
import { CoordinateFields } from '@/features/pick-point/PickPointMap'
import { useRoleMode } from '@/features/switch-role/model'
import {
  geolocationErrorMessage,
  requestGeolocationDetailed,
  useUserPoint,
} from '@/features/user-point/model'
import { plural } from '@/shared/lib/plural'
import { Button } from '@/shared/ui/Button'
import { OrderCard } from '@/widgets/order-card/OrderCard'
import { MapView } from '@/widgets/map/MapView'
import { buildMarkers, type MapMarker } from '@/widgets/map/markers'

const ORDER_FORMS: [string, string, string] = ['заказ', 'заказа', 'заказов']

/** Only used to place the map before a point has been picked. */
const FALLBACK_POINT: Point = { lat: 55.7558, lon: 37.6173 }

const NO_POINT_FILTERS: FeedFilters = { ...DEFAULT_FILTERS, ...FALLBACK_POINT }

/** Negative id, so the draft pin can never collide with a real order. */
const DRAFT_MARKER_ID = -1

const secondaryLinkClasses =
  'inline-flex min-h-11 items-center justify-center rounded-xl bg-sage-100 px-4 text-base font-medium text-moss-600 transition-colors hover:bg-mint-300 focus-visible:ring-2 focus-visible:ring-leaf-500 focus-visible:outline-none'

/** Back arrow reused by the compact back control. */
function BackIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-5"
      aria-hidden="true"
    >
      <path d="M15 18l-6-6 6-6" />
    </svg>
  )
}

/** Crosshair reused by the "my location" button. */
function LocateIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      className="size-5"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="6" />
      <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
    </svg>
  )
}

function savedHistoryIndex(): number {
  const state = window.history.state as { idx?: number } | null
  return state?.idx ?? 0
}

/** Full map screen: search around the stored point and browse found orders. */
export function MapPage() {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const [point, setPoint] = useUserPoint()
  const [mode] = useRoleMode()
  const notifyProposalCreated = useProposalCreatedToast()
  const [draft, setDraftState] = useState<Point | null>(null)
  const draftRef = useRef<Point | null>(null)
  const [highlightId, setHighlightId] = useState<number | null>(null)
  const [respondOrder, setRespondOrder] = useState<Order | null>(null)
  const [locating, setLocating] = useState(false)
  const [locateError, setLocateError] = useState<string | null>(null)
  const [coordsOpen, setCoordsOpen] = useState(false)
  const locatingRef = useRef(false)
  const search = searchParams.toString()

  const filters = useMemo(() => (point ? parseFilters(search, point) : null), [point, search])

  const query = useInfiniteQuery({
    queryKey: qk.orders.map(mode, filters ?? NO_POINT_FILTERS),
    queryFn: ({ pageParam }) => {
      if (!filters) throw new Error('Map requires a point')
      return fetchAvailableOrders(filters, pageParam)
    },
    initialPageParam: 1,
    getNextPageParam: (lastPage, pages) =>
      lastPage.total !== null && pages.length * FEED_PAGE_SIZE < lastPage.total
        ? pages.length + 1
        : undefined,
    enabled: filters !== null,
  })

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query
  const orders = useMemo(
    () => query.data?.pages.flatMap((page) => page.orders) ?? [],
    [query.data],
  )

  const markers = useMemo<MapMarker[]>(() => {
    const orderMarkers = buildMarkers(orders)
    if (draft === null) return orderMarkers
    return [
      ...orderMarkers,
      { id: DRAFT_MARKER_ID, lat: draft.lat, lon: draft.lon, price: null, label: 'Точка поиска' },
    ]
  }, [orders, draft])

  const center: Point = filters ?? draft ?? FALLBACK_POINT
  const total = query.data?.pages[0]?.total ?? orders.length
  const showCount = !query.isLoading && !query.isError && total > 0
  // Never present the whole result set as if every order were already on the
  // map: only the first page (20) is loaded until «Показать ещё» is pressed.
  const countLabel =
    total > orders.length
      ? `Показано ${orders.length} из ${total}`
      : `${total} ${plural(total, ORDER_FORMS)}`

  /** Draft pin lives in state and in a ref, so a pending geolocation can see it. */
  function changeDraft(next: Point | null): void {
    draftRef.current = next
    setDraftState(next)
  }

  function goBack(): void {
    if (savedHistoryIndex() > 0) navigate(-1)
    else navigate('/')
  }

  /** Both the marker and the card open the order details. */
  function openOrder(id: number): void {
    navigate(`/orders/${id}`)
  }

  /** A click on the map always offers a new search point, filters or not. */
  function handleMapClick(next: Point): void {
    setHighlightId(null)
    changeDraft(next)
  }

  function searchAroundDraft(): void {
    if (draft === null) return
    // Persisting the point re-derives the filters from the URL, so the search
    // text, radius and every other filter survive the re-selection.
    setPoint(draft)
    changeDraft(null)
    setHighlightId(null)
  }

  /** Applies coordinates typed on a keyboard, bypassing the map click. */
  function applyCoordinates(next: Point): void {
    setPoint(next)
    changeDraft(null)
    setHighlightId(null)
    setCoordsOpen(false)
  }

  /**
   * Refreshes the search point from the browser. A denied or missing
   * geolocation only shows a short inline message: the map and the existing
   * point keep working.
   */
  async function locateMe(): Promise<void> {
    if (locatingRef.current) return
    locatingRef.current = true
    setLocating(true)
    setLocateError(null)
    // A draft picked while the request was pending must survive the response.
    const draftBefore = draftRef.current

    try {
      const result = await requestGeolocationDetailed()
      if (!result.ok) {
        setLocateError(geolocationErrorMessage(result.reason))
        return
      }
      setPoint(result.point)
      if (draftRef.current === draftBefore) changeDraft(null)
      setHighlightId(null)
    } finally {
      locatingRef.current = false
      setLocating(false)
    }
  }

  /** Same radius steps as the feed: the next value in `RADIUS_STEPS`. */
  function widenRadius(): void {
    if (!filters || isMaxRadius(filters.radiusKm)) return
    setSearchParams(toSearchParams({ ...filters, radiusKm: nextRadius(filters.radiusKm) }), {
      replace: true,
    })
  }

  return (
    <section className="relative">
      <div className="relative overflow-hidden rounded-xl border border-line bg-card">
        <MapView
          markers={markers}
          center={center}
          highlightId={highlightId}
          onSelect={openOrder}
          onMapClick={handleMapClick}
          fitBounds
          className="map-screen h-[calc(100dvh-10rem-env(safe-area-inset-bottom))] min-h-96 lg:h-[calc(100dvh-11rem)]"
        />

        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex flex-col gap-2 p-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="pointer-events-auto flex max-w-full flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              aria-label="Назад к списку"
              title="Назад к списку"
              onClick={goBack}
              className="min-w-11 px-2.5 shadow-md"
            >
              <BackIcon />
            </Button>
            {showCount && (
              <p className="rounded-full bg-card px-3 py-2 text-sm font-medium text-muted-strong shadow-md">
                {countLabel}
              </p>
            )}
            <Button
              variant="secondary"
              size="sm"
              aria-label="Моё местоположение"
              title="Моё местоположение"
              className="min-w-11 px-2.5 shadow-md"
              loading={locating}
              onClick={() => void locateMe()}
            >
              {!locating && <LocateIcon />}
            </Button>
            <div className="relative">
              <Button
                variant="secondary"
                size="sm"
                aria-expanded={coordsOpen}
                aria-controls="map-coordinates"
                className="shadow-md"
                onClick={() => setCoordsOpen((open) => !open)}
              >
                Координаты
              </Button>
              {coordsOpen && (
                <div
                  id="map-coordinates"
                  className="absolute top-full left-0 z-20 mt-2 w-72 max-w-[calc(100vw-1.5rem)] rounded-xl border border-line bg-card p-3 shadow-lg"
                >
                  <CoordinateFields
                    value={draft ?? point}
                    onApply={applyCoordinates}
                    idPrefix="map"
                  />
                </div>
              )}
            </div>
            {locateError !== null && (
              <p
                role="alert"
                className="rounded-xl bg-card px-3 py-2 text-sm font-medium text-terracotta-600 shadow-md"
              >
                {locateError}
              </p>
            )}
          </div>

          {filters !== null && (
            <div className="pointer-events-auto flex flex-wrap items-center gap-2 sm:justify-end">
              <AutoSearchToggle
                point={point}
                radiusKm={filters.radiusKm}
                className="shadow-md"
              />
              {!query.isLoading && !query.isError && !isMaxRadius(filters.radiusKm) && (
                <Button
                  variant="secondary"
                  size="sm"
                  className="shadow-md"
                  onClick={widenRadius}
                >
                  Увеличить радиус
                </Button>
              )}
            </div>
          )}
        </div>

        {filters === null && draft === null && (
          <div className="absolute inset-x-3 bottom-3 z-10 flex flex-col gap-2 rounded-xl border border-line bg-card p-4 shadow-lg">
            <p className="text-base font-semibold text-forest-900">Выберите точку на карте</p>
            <p className="text-sm text-muted-strong">
              Нажмите на карту, введите координаты или разрешите геолокацию. Точку можно
              изменить в любой момент.
            </p>
            <Button className="self-start" disabled onClick={searchAroundDraft}>
              Искать здесь
            </Button>
          </div>
        )}

        {draft !== null && orders.length === 0 && (
          <div className="absolute inset-x-3 bottom-3 z-10 flex flex-col gap-2 rounded-xl border border-line bg-card p-4 shadow-lg">
            <p className="text-base font-semibold text-forest-900">Искать здесь?</p>
            <p className="text-sm text-muted-strong">
              Покажем заказы вокруг новой точки. Поиск и фильтры сохранятся.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button onClick={searchAroundDraft}>Искать здесь</Button>
              <Button variant="ghost" onClick={() => changeDraft(null)}>
                Отмена
              </Button>
            </div>
          </div>
        )}

        {/* On mobile the header stacks (back + counter) and can gain an inline
            geolocation message, so status banners start below it. */}
        {query.isLoading && (
          <p
            role="status"
            className="absolute top-40 left-1/2 z-10 -translate-x-1/2 rounded-full bg-card px-4 py-2 text-sm text-muted-strong shadow-md sm:top-20"
          >
            Загружаем заказы…
          </p>
        )}

        {query.isError && (
          <div
            role="alert"
            className="absolute top-40 left-1/2 z-10 flex w-[calc(100%-1.5rem)] max-w-sm -translate-x-1/2 flex-col items-center gap-2 rounded-xl border border-line bg-card p-4 text-center shadow-lg sm:top-20"
          >
            <p className="text-base font-semibold text-forest-900">Не удалось загрузить заказы</p>
            <p className="text-sm text-muted-strong">Проверьте соединение и попробуйте ещё раз.</p>
            <Button size="sm" onClick={() => void query.refetch()}>
              Повторить
            </Button>
          </div>
        )}

        {filters !== null && !query.isLoading && !query.isError && orders.length === 0 && (
          <div className="absolute top-40 left-1/2 z-10 flex w-[calc(100%-1.5rem)] max-w-sm -translate-x-1/2 flex-col items-center gap-2 rounded-xl border border-line bg-card p-4 text-center shadow-lg sm:top-20">
            <p className="text-base font-semibold text-forest-900">
              В радиусе {filters.radiusKm} км заказов нет
            </p>
            <p className="text-sm text-muted-strong">
              Нажмите на карту, чтобы выбрать другую точку, или увеличьте радиус.
            </p>
            {mode === 'customer' && (
              <>
                <p className="text-sm text-muted-strong">
                  Карта показывает заказы других заказчиков. Свои заказы — в разделе «Мои
                  заказы».
                </p>
                <Link to="/my/orders" className={secondaryLinkClasses}>
                  Мои заказы
                </Link>
              </>
            )}
          </div>
        )}

        {orders.length > 0 && point !== null && (
          <div className="absolute inset-x-0 bottom-0 z-10 border-t border-line bg-card/95 backdrop-blur">
            <div aria-hidden="true" className="mx-auto mt-2 h-1.5 w-10 rounded-full bg-line" />

            {hasNextPage && (
              <div className="flex justify-end px-3 pt-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void fetchNextPage()}
                  loading={isFetchingNextPage}
                >
                  Показать ещё
                </Button>
              </div>
            )}

            {draft !== null && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-2">
                <p className="text-sm font-medium text-forest-900">Новая точка поиска</p>
                <div className="flex gap-2">
                  <Button size="sm" variant="ghost" onClick={() => changeDraft(null)}>
                    Отмена
                  </Button>
                  <Button size="sm" onClick={searchAroundDraft}>
                    Искать здесь
                  </Button>
                </div>
              </div>
            )}

            <div
              role="list"
              aria-label="Найденные заказы"
              className="flex snap-x snap-mandatory gap-3 overflow-x-auto px-3 pt-2 pb-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              {orders.map((order) => (
                <div
                  key={order.id}
                  data-order-id={order.id}
                  className="w-72 max-w-[calc(100vw-3rem)] shrink-0 snap-start"
                  onMouseEnter={() => setHighlightId(order.id)}
                  onFocus={() => setHighlightId(order.id)}
                  onMouseLeave={() => setHighlightId(null)}
                  onBlur={() => setHighlightId(null)}
                >
                  <OrderCard
                    order={order}
                    userPoint={point}
                    to={`/orders/${order.id}`}
                    selected={highlightId === order.id}
                    onRespond={() => setRespondOrder(order)}
                  />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <ProposalDialog
        order={respondOrder}
        onClose={() => setRespondOrder(null)}
        onCreated={(orderId) => {
          setRespondOrder(null)
          notifyProposalCreated(orderId)
        }}
      />
    </section>
  )
}
