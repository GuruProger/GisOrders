import L from 'leaflet'
import { useEffect } from 'react'
import { MapContainer, Marker, TileLayer, useMap, useMapEvents } from 'react-leaflet'
import type { Point } from '@/entities/order/lib/distance'
import { cn } from '@/shared/lib/cn'
import { MarkerClusterGroup } from './MarkerClusterGroup'
import type { MapMarker } from './markers'

const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
const DEFAULT_ZOOM = 13
const FOCUS_ZOOM = 15

/**
 * True when the user asked the system to reduce motion. Leaflet's `flyTo` and
 * animated `fitBounds` are skipped then: the viewport jumps instead of gliding.
 */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export interface MapViewProps {
  markers: MapMarker[]
  center: Point
  /** Explicit selection: the map flies to this marker. */
  selectedId?: number | null
  /** Hover/focus highlight only; never moves the viewport. */
  highlightId?: number | null
  onSelect?(id: number): void
  className?: string
  /** Enables point picking: called with the coordinates of a map click. */
  onMapClick?(point: Point): void
  /** Fits the user point and every marker into view when the results change. */
  fitBounds?: boolean
}

/** Price pill with a small stem, matching the feed's money formatting. */
function markerIcon(label: string, selected: boolean): L.DivIcon {
  const pill = [
    'inline-flex min-h-11 min-w-11 items-center justify-center rounded-full border-2 border-white bg-moss-600 px-3 text-sm font-semibold leading-none text-white shadow-md',
    selected ? 'ring-2 ring-moss-600 ring-offset-2 ring-offset-white' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return L.divIcon({
    className: 'order-marker',
    html: `<span class="flex flex-col items-center"><span class="${pill}">${label}</span><span class="h-2 w-0.5 bg-moss-600"></span></span>`,
    iconSize: [180, 52],
    iconAnchor: [90, 52],
    popupAnchor: [0, -52],
  })
}

interface RecenterProps {
  center: Point
  selected: MapMarker | null
}

/** Keeps the viewport on the user point and follows the selected marker. */
function Recenter({ center, selected }: RecenterProps) {
  const map = useMap()
  const { lat, lon } = center
  const selectedId = selected?.id
  const selectedLat = selected?.lat
  const selectedLon = selected?.lon

  useEffect(() => {
    map.setView([lat, lon], DEFAULT_ZOOM)
  }, [map, lat, lon])

  useEffect(() => {
    if (selectedLat === undefined || selectedLon === undefined) return
    if (prefersReducedMotion()) map.setView([selectedLat, selectedLon], FOCUS_ZOOM)
    else map.flyTo([selectedLat, selectedLon], FOCUS_ZOOM)
  }, [map, selectedId, selectedLat, selectedLon])

  return null
}

/** Fits the user point and the visible results so markers are never off-screen. */
function FitBounds({ center, markers }: { center: Point; markers: MapMarker[] }) {
  const map = useMap()
  const markerSignature = markers.map((marker) => `${marker.id}:${marker.lat}:${marker.lon}`).join('|')

  useEffect(() => {
    if (markers.length === 0) return

    const corners: Array<[number, number]> = [
      [center.lat, center.lon],
      ...markers.map((marker): [number, number] => [marker.lat, marker.lon]),
    ]

    map.fitBounds(L.latLngBounds(corners), {
      padding: [96, 56],
      maxZoom: FOCUS_ZOOM,
      animate: !prefersReducedMotion(),
    })
    // `markerSignature` collapses the array identity into the values that matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, center.lat, center.lon, markerSignature])

  return null
}

/** Leaflet keeps the size it saw on mount, so a hidden container stays broken until invalidated. */
function MapSizer() {
  const map = useMap()

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return

    const container = map.getContainer()
    const observer = new ResizeObserver(() => map.invalidateSize())
    observer.observe(container)

    return () => observer.disconnect()
  }, [map])

  return null
}

/** Forwards background clicks when the page is picking a search point. */
export function MapEvents({ onClick }: { onClick(point: Point): void }) {
  useMapEvents({
    click(event) {
      onClick({ lat: event.latlng.lat, lon: event.latlng.lng })
    },
  })
  return null
}

/** Leaflet map with clustered price markers, reusable by the map screen and feed. */
export function MapView({
  markers,
  center,
  selectedId = null,
  highlightId = null,
  onSelect,
  className,
  onMapClick,
  fitBounds = false,
}: MapViewProps) {
  const selected = markers.find((marker) => marker.id === selectedId) ?? null

  return (
    <MapContainer
      center={[center.lat, center.lon]}
      zoom={DEFAULT_ZOOM}
      scrollWheelZoom
      attributionControl={false}
      className={cn('relative z-0 w-full', className)}
    >
      <TileLayer url={TILE_URL} />

      <Recenter center={center} selected={selected} />

      {fitBounds && <FitBounds center={center} markers={markers} />}

      <MapSizer />

      {onMapClick && <MapEvents onClick={onMapClick} />}

      <MarkerClusterGroup>
        {markers.map((marker) => (
          <Marker
            key={marker.id}
            position={[marker.lat, marker.lon]}
            icon={markerIcon(marker.label, marker.id === selectedId || marker.id === highlightId)}
            title={marker.label}
            alt={marker.label}
            keyboard
            eventHandlers={{ click: () => onSelect?.(marker.id) }}
          />
        ))}
      </MarkerClusterGroup>
    </MapContainer>
  )
}
