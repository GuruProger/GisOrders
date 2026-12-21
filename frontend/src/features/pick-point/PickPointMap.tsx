import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { Point } from '@/entities/order/lib/distance'
import { cn } from '@/shared/lib/cn'
import { STORAGE_KEYS, getJson } from '@/shared/lib/storage'
import { Button } from '@/shared/ui/Button'
import { Field } from '@/shared/ui/Field'
import { Input } from '@/shared/ui/Input'
import { MapView } from '@/widgets/map/MapView'

const FALLBACK_CENTER: Point = { lat: 55.7558, lon: 37.6173 }

/** Accepts both `55.75` and the Russian decimal comma `55,75`. */
function parseCoordinate(raw: string): number | null {
  const normalized = raw.trim().replace(',', '.')
  if (normalized === '') return null
  const parsed = Number(normalized)
  return Number.isFinite(parsed) ? parsed : null
}

export interface CoordinateFieldsProps {
  /** Point that prefills the inputs; changes from the map are mirrored back. */
  value: Point | null
  onApply(point: Point): void
  disabled?: boolean
  /** Input id prefix, so two forms on one page never collide. */
  idPrefix?: string
  className?: string
}

/**
 * Keyboard-accessible alternative to clicking the map: two validated number
 * fields plus an apply button. Used by the order form and the map screen.
 */
export function CoordinateFields({
  value,
  onApply,
  disabled = false,
  idPrefix = 'point',
  className,
}: CoordinateFieldsProps) {
  const [lat, setLat] = useState(value === null ? '' : String(value.lat))
  const [lon, setLon] = useState(value === null ? '' : String(value.lon))
  const [error, setError] = useState<string | null>(null)

  const valueLat = value?.lat
  const valueLon = value?.lon

  useEffect(() => {
    if (valueLat === undefined || valueLon === undefined) return
    setLat(String(valueLat))
    setLon(String(valueLon))
    setError(null)
  }, [valueLat, valueLon])

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const parsedLat = parseCoordinate(lat)
    const parsedLon = parseCoordinate(lon)

    if (parsedLat === null || parsedLon === null) {
      setError('Введите широту и долготу числами, например 55,75 и 37,61.')
      return
    }
    if (parsedLat < -90 || parsedLat > 90) {
      setError('Широта должна быть от −90 до 90.')
      return
    }
    if (parsedLon < -180 || parsedLon > 180) {
      setError('Долгота должна быть от −180 до 180.')
      return
    }

    setError(null)
    onApply({ lat: parsedLat, lon: parsedLon })
  }

  const latId = `${idPrefix}-lat`
  const lonId = `${idPrefix}-lon`
  const errorId = `${idPrefix}-coordinates-error`
  const describedBy = error === null ? undefined : errorId

  return (
    <form
      onSubmit={submit}
      aria-label="Координаты точки"
      className={cn('flex flex-col gap-2', className)}
    >
      <div className="flex gap-2">
        <Field label="Широта" htmlFor={latId} className="min-w-0 flex-1">
          <Input
            id={latId}
            value={lat}
            onChange={(event) => setLat(event.target.value)}
            inputMode="decimal"
            autoComplete="off"
            placeholder="55,75"
            aria-describedby={describedBy}
            aria-invalid={error === null ? undefined : 'true'}
            disabled={disabled}
          />
        </Field>
        <Field label="Долгота" htmlFor={lonId} className="min-w-0 flex-1">
          <Input
            id={lonId}
            value={lon}
            onChange={(event) => setLon(event.target.value)}
            inputMode="decimal"
            autoComplete="off"
            placeholder="37,61"
            aria-describedby={describedBy}
            aria-invalid={error === null ? undefined : 'true'}
            disabled={disabled}
          />
        </Field>
      </div>
      {error !== null && (
        <p id={errorId} role="alert" className="text-sm text-terracotta-600">
          {error}
        </p>
      )}
      <Button type="submit" size="sm" variant="secondary" disabled={disabled} className="self-start">
        Применить координаты
      </Button>
    </form>
  )
}

export interface PickPointMapProps {
  point: Point | null
  onPick(point: Point): void
  disabled?: boolean
}

/**
 * Map for choosing an order location: a click sets the point, the GPS button
 * asks the browser, and the coordinate fields cover keyboard-only users.
 */
export function PickPointMap({ point, onPick, disabled = false }: PickPointMapProps) {
  const [geoError, setGeoError] = useState<string | null>(null)
  const [locating, setLocating] = useState(false)
  const locatingRef = useRef(false)
  const center = point ?? getJson<Point>(STORAGE_KEYS.point) ?? FALLBACK_CENTER

  function locate(): void {
    if (locatingRef.current) return

    if (!('geolocation' in navigator)) {
      setGeoError(
        'Геолокация недоступна в этом браузере. Поставьте точку кликом по карте или введите координаты.',
      )
      return
    }

    locatingRef.current = true
    setLocating(true)
    setGeoError(null)

    navigator.geolocation.getCurrentPosition(
      (position) => {
        locatingRef.current = false
        setLocating(false)
        onPick({ lat: position.coords.latitude, lon: position.coords.longitude })
      },
      () => {
        locatingRef.current = false
        setLocating(false)
        setGeoError(
          'Не удалось определить местоположение. Поставьте точку кликом по карте или введите координаты.',
        )
      },
      { timeout: 10_000 },
    )
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="h-72 w-full overflow-hidden rounded-xl border border-line">
        <MapView
          markers={
            point
              ? [{ id: 0, lat: point.lat, lon: point.lon, price: null, label: 'Точка заказа' }]
              : []
          }
          center={center}
          onMapClick={disabled ? undefined : onPick}
          className="h-full"
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={locate}
          loading={locating}
          disabled={disabled}
        >
          Моё местоположение
        </Button>
        {geoError !== null && (
          <p role="alert" className="text-sm text-terracotta-600">
            {geoError}
          </p>
        )}
      </div>

      <CoordinateFields
        value={point}
        onApply={onPick}
        disabled={disabled}
        idPrefix="pick-point"
        className="rounded-xl border border-line bg-card p-3"
      />
    </div>
  )
}
