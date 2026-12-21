import { STORAGE_KEYS, getJson, removeItem, setJson } from '@/shared/lib/storage'
import { EMPTY_FORM, type OrderFormValues } from './schema'

/**
 * Unsaved order form state persisted to `localStorage` so an accidental close
 * does not lose the input. Photos are stored as uploaded URLs only — `File`
 * objects cannot be serialized.
 */
export interface OrderDraft extends OrderFormValues {
  point: { lat: number; lon: number } | null
  photos: string[]
}

/**
 * One debounced timer per storage key: the create draft and each order's edit
 * draft are written independently, so one mode cannot cancel another's save.
 */
const timers = new Map<string, ReturnType<typeof setTimeout>>()

function scheduleSave(key: string, write: () => void): void {
  const pending = timers.get(key)
  if (pending !== undefined) clearTimeout(pending)
  timers.set(
    key,
    setTimeout(() => {
      timers.delete(key)
      write()
    }, 500),
  )
}

function cancelSave(key: string): void {
  const pending = timers.get(key)
  if (pending === undefined) return
  clearTimeout(pending)
  timers.delete(key)
}

function editDraftTimerKey(orderId: number): string {
  return `${STORAGE_KEYS.editDrafts}:${orderId}`
}

/**
 * Storage is user-editable: drop malformed point/photo values instead of
 * letting them reach the map or the photo list.
 */
function normalizeDraft(raw: unknown): OrderDraft | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null

  const draft = raw as Partial<OrderDraft>
  const rawPoint = draft.point as unknown
  const point =
    rawPoint !== null &&
    typeof rawPoint === 'object' &&
    typeof (rawPoint as { lat?: unknown }).lat === 'number' &&
    typeof (rawPoint as { lon?: unknown }).lon === 'number' &&
    Number.isFinite((rawPoint as { lat: number }).lat) &&
    Number.isFinite((rawPoint as { lon: number }).lon)
      ? { lat: (rawPoint as { lat: number }).lat, lon: (rawPoint as { lon: number }).lon }
      : null

  const rawPhotos = draft.photos as unknown
  const photos = Array.isArray(rawPhotos)
    ? rawPhotos.filter((url): url is string => typeof url === 'string')
    : []

  return { ...draftToFormValues(draft), point, photos }
}

/** Debounced write: bursts of keystrokes produce a single storage update. */
export function saveDraft(draft: OrderDraft): void {
  scheduleSave(STORAGE_KEYS.draft, () => setJson(STORAGE_KEYS.draft, draft))
}

export function loadDraft(): OrderDraft | null {
  return normalizeDraft(getJson<unknown>(STORAGE_KEYS.draft))
}

function readEditDrafts(): Record<string, unknown> {
  const stored = getJson<unknown>(STORAGE_KEYS.editDrafts)
  if (stored === null || typeof stored !== 'object' || Array.isArray(stored)) return {}
  return stored as Record<string, unknown>
}

/** Edit drafts live in their own key, keyed by order id, so create is untouched. */
export function saveEditDraft(orderId: number, draft: OrderDraft): void {
  scheduleSave(editDraftTimerKey(orderId), () => {
    const all = readEditDrafts()
    all[String(orderId)] = draft
    setJson(STORAGE_KEYS.editDrafts, all)
  })
}

export function loadEditDraft(orderId: number): OrderDraft | null {
  return normalizeDraft(readEditDrafts()[String(orderId)])
}

export function clearEditDraft(orderId: number): void {
  cancelSave(editDraftTimerKey(orderId))
  const all = readEditDrafts()
  if (!(String(orderId) in all)) return
  delete all[String(orderId)]
  if (Object.keys(all).length === 0) removeItem(STORAGE_KEYS.editDrafts)
  else setJson(STORAGE_KEYS.editDrafts, all)
}

/**
 * Turns a stored draft into form values. Older drafts may miss fields, so
 * every value falls back to the empty form instead of `undefined`.
 */
export function draftToFormValues(draft: OrderDraft | null | Partial<OrderDraft>): OrderFormValues {
  if (draft === null) return EMPTY_FORM
  return {
    title: draft.title ?? '',
    description: draft.description ?? '',
    min_price: draft.min_price ?? '',
    max_price: draft.max_price ?? '',
    deadline: draft.deadline ?? '',
    address: draft.address ?? '',
    tree_type: draft.tree_type ?? '',
    tree_height: draft.tree_height ?? '',
    tree_diameter: draft.tree_diameter ?? '',
  }
}

/** Cancels a pending write and drops the stored create-mode draft. */
export function clearDraft(): void {
  cancelSave(STORAGE_KEYS.draft)
  removeItem(STORAGE_KEYS.draft)
}

/** Cancels every pending draft write and drops both draft stores (tests, logout). */
export function clearAllDrafts(): void {
  for (const pending of timers.values()) clearTimeout(pending)
  timers.clear()
  removeItem(STORAGE_KEYS.draft)
  removeItem(STORAGE_KEYS.editDrafts)
}
