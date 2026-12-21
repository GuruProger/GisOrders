import { useCallback, useEffect, useState } from 'react'
import type { Point } from '@/entities/order/lib/distance'
import { getJson, setJson, STORAGE_KEYS } from '@/shared/lib/storage'

function readStoredPoint(): Point | null {
  const stored = getJson<Point>(STORAGE_KEYS.point)
  if (!stored) return null
  if (!Number.isFinite(stored.lat) || !Number.isFinite(stored.lon)) return null
  return { lat: stored.lat, lon: stored.lon }
}

function geolocationAvailable(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.geolocation?.getCurrentPosition === 'function'
  )
}

/** Why the browser could not provide a position. */
export type GeolocationFailure = 'unsupported' | 'denied' | 'unavailable'

/** Detailed outcome of a geolocation request; keeps the reason for the UI. */
export type GeolocationResult =
  | { ok: true; point: Point }
  | { ok: false; reason: GeolocationFailure }

const GEOLOCATION_MESSAGES: Record<GeolocationFailure, string> = {
  unsupported:
    'Браузер не поддерживает геолокацию. Выберите точку на карте или введите координаты.',
  denied:
    'Доступ к геолокации запрещён. Разрешите его в настройках браузера или выберите точку на карте.',
  unavailable:
    'Не удалось определить местоположение. Попробуйте ещё раз или выберите точку на карте.',
}

/** Human-readable, accessible explanation for a failed geolocation request. */
export function geolocationErrorMessage(reason: GeolocationFailure): string {
  return GEOLOCATION_MESSAGES[reason]
}

/**
 * Asks the browser for a fresh point and keeps the failure reason, so the feed
 * and the map can explain a denial instead of failing silently.
 */
export function requestGeolocationDetailed(): Promise<GeolocationResult> {
  if (!geolocationAvailable()) {
    return Promise.resolve({ ok: false, reason: 'unsupported' })
  }

  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (position) => {
        resolve({
          ok: true,
          point: { lat: position.coords.latitude, lon: position.coords.longitude },
        })
      },
      (error) => {
        resolve({
          ok: false,
          reason: error?.code === 1 ? 'denied' : 'unavailable',
        })
      },
      { timeout: 8000, maximumAge: 60_000 },
    )
  })
}

/**
 * Asks the browser for a fresh point. Resolves `null` when geolocation is
 * missing, denied or times out; the caller decides whether to prompt again.
 */
export function requestGeolocation(): Promise<Point | null> {
  return requestGeolocationDetailed().then((result) => (result.ok ? result.point : null))
}

/**
 * The point the feed searches around. It is read from `localStorage`
 * synchronously, so a previously chosen point is available on the very first
 * render. Without one we ask the browser once; a missing or denied geolocation
 * leaves the point `null` instead of inventing coordinates.
 */
export function useUserPoint(): [Point | null, (point: Point) => void] {
  const [point, setPointState] = useState<Point | null>(readStoredPoint)

  const setPoint = useCallback((next: Point) => {
    setJson(STORAGE_KEYS.point, next)
    setPointState(next)
  }, [])

  useEffect(() => {
    if (point !== null || !geolocationAvailable()) return

    let active = true
    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (!active) return
        setPoint({
          lat: position.coords.latitude,
          lon: position.coords.longitude,
        })
      },
      () => {
        // Denied or unavailable: the feed asks for a point in a later task.
      },
      { timeout: 8000, maximumAge: 60_000 },
    )

    return () => {
      active = false
    }
  }, [point, setPoint])

  return [point, setPoint]
}
