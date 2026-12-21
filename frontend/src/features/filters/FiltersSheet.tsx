import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { FeedFilters, SortField, SortOrder } from '@/api/types'
import { requestGeolocation } from '@/features/user-point/model'
import { TREE_TYPES } from '@/shared/config/trees'
import { cn } from '@/shared/lib/cn'
import { Button } from '@/shared/ui/Button'
import { Field } from '@/shared/ui/Field'
import { Input } from '@/shared/ui/Input'
import { Modal } from '@/shared/ui/Modal'
import { DEFAULT_FILTERS } from './model'

export interface FiltersSheetProps {
  open: boolean
  value: FeedFilters
  total: number | null
  onApply: (next: FeedFilters) => void
  onClose: () => void
}

const RADIUS_OPTIONS = [1, 5, 10, 25, 50] as const

const HEIGHT_OPTIONS: ReadonlyArray<{ label: string; value: number | null }> = [
  { label: 'Любая', value: null },
  { label: 'до 10 м', value: 10 },
  { label: 'до 20 м', value: 20 },
]

const SORT_FIELDS: ReadonlyArray<{ label: string; value: SortField }> = [
  { label: 'Новые', value: 'created_at' },
  { label: 'По сроку', value: 'deadline' },
  { label: 'По цене', value: 'min_price' },
]

const SORT_ORDERS: ReadonlyArray<{ label: string; value: SortOrder }> = [
  { label: 'Сначала новые', value: 'desc' },
  { label: 'Сначала старые', value: 'asc' },
]

/** Blank input means "no limit"; negatives are clamped to zero. */
function parseNonNegative(raw: string): number | null {
  if (raw.trim() === '') return null
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) return null
  return Math.max(0, parsed)
}

const selectClasses =
  'min-h-11 w-full rounded-xl border border-line bg-card px-3 text-base text-forest-900 focus-visible:ring-2 focus-visible:ring-leaf-500 focus-visible:outline-none'

const chipClasses = (selected: boolean): string =>
  cn(
    'inline-flex min-h-11 items-center justify-center rounded-full border px-4 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-leaf-500 focus-visible:outline-none',
    selected
      ? 'border-moss-600 bg-sage-100 text-moss-600'
      : 'border-line bg-card text-forest-900 hover:border-moss-600',
  )

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold text-forest-900">{title}</h3>
      {children}
    </section>
  )
}

interface RadioOption<T> {
  label: string
  value: T
}

interface FilterRadioGroupProps<T> {
  label: string
  options: ReadonlyArray<RadioOption<T>>
  value: T
  onChange(value: T): void
}

/**
 * Radio group with roving tabindex and arrow/Home/End navigation, mirroring
 * the keyboard contract used by `RoleSwitch`.
 */
function FilterRadioGroup<T>({
  label,
  options,
  value,
  onChange,
}: FilterRadioGroupProps<T>) {
  const buttons = useRef<Array<HTMLButtonElement | null>>([])
  const selectedIndex = options.findIndex((option) => Object.is(option.value, value))
  const tabbableIndex = selectedIndex >= 0 ? selectedIndex : 0

  function selectAt(index: number): void {
    const option = options[index]
    if (!option) return
    onChange(option.value)
    buttons.current[index]?.focus()
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number): void {
    const count = options.length
    if (count === 0) return

    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault()
      selectAt((index + 1) % count)
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault()
      selectAt((index - 1 + count) % count)
    } else if (event.key === 'Home') {
      event.preventDefault()
      selectAt(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      selectAt(count - 1)
    }
  }

  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((option, index) => {
        const checked = Object.is(option.value, value)
        return (
          <button
            key={option.label}
            ref={(node) => {
              buttons.current[index] = node
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={index === tabbableIndex ? 0 : -1}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className={chipClasses(checked)}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

/**
 * Feed filter sheet built on the shared accessible `Modal` (native showModal
 * when available, jsdom-safe fallback) so focus is trapped and returned, the
 * background is inert and body scroll is locked while open.
 */
export function FiltersSheet({ open, value, total, onApply, onClose }: FiltersSheetProps) {
  const locationRequest = useRef(0)
  const [working, setWorking] = useState(value)
  const [locating, setLocating] = useState(false)
  const [locationMessage, setLocationMessage] = useState<'success' | 'error' | null>(null)

  useEffect(() => {
    if (!open) return
    locationRequest.current += 1
    setWorking(value)
    setLocating(false)
    setLocationMessage(null)
  }, [open])

  function update(patch: Partial<FeedFilters>): void {
    setWorking((current) => ({ ...current, ...patch }))
  }

  async function handleLocate(): Promise<void> {
    const request = locationRequest.current + 1
    locationRequest.current = request
    setLocating(true)
    setLocationMessage(null)

    try {
      const point = await requestGeolocation()
      if (request !== locationRequest.current) return
      if (point) {
        update({ lat: point.lat, lon: point.lon })
        setLocationMessage('success')
      } else {
        setLocationMessage('error')
      }
    } catch {
      if (request === locationRequest.current) setLocationMessage('error')
    } finally {
      if (request === locationRequest.current) setLocating(false)
    }
  }

  function setMinPrice(raw: string): void {
    const next = parseNonNegative(raw)
    setWorking((current) => {
      const max = current.maxPrice ?? null
      return {
        ...current,
        minPrice: next,
        maxPrice: next !== null && max !== null && max < next ? next : max,
      }
    })
  }

  function setMaxPrice(raw: string): void {
    const next = parseNonNegative(raw)
    setWorking((current) => {
      const min = current.minPrice ?? null
      return {
        ...current,
        maxPrice: next,
        minPrice: next !== null && min !== null && min > next ? next : min,
      }
    })
  }

  function handleReset(): void {
    const next: FeedFilters = {
      ...DEFAULT_FILTERS,
      lat: working.lat,
      lon: working.lon,
    }
    setWorking(next)
    onApply(next)
  }

  function handleApply(): void {
    onApply(working)
    onClose()
  }

  if (!open) return null

  const applyLabel = total === null ? 'Показать' : `Показать ${total}`

  return (
    <Modal
      open={open}
      labelledBy="filters-sheet-title"
      onRequestClose={onClose}
      variant="sheet"
      backdropClassName="bg-forest-900/50"
      dialogClassName="max-w-lg"
    >
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
        <h2 id="filters-sheet-title" className="text-lg font-semibold text-forest-900">
          Фильтры
        </h2>
        <button
          type="button"
          aria-label="Закрыть фильтры"
          onClick={onClose}
          className="inline-flex size-11 items-center justify-center rounded-full text-muted-strong transition-colors hover:text-forest-900 focus-visible:ring-2 focus-visible:ring-leaf-500 focus-visible:outline-none"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            className="size-5"
            aria-hidden="true"
          >
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      </div>

      <div className="flex flex-col gap-6 px-4 py-4">
        <Section title="Где искать">
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              loading={locating}
              onClick={() => void handleLocate()}
            >
              {locating ? 'Определяем…' : 'Моё местоположение'}
            </Button>
            <Link
              to="/map"
              className="inline-flex min-h-11 items-center justify-center rounded-xl border border-line px-4 text-base font-medium text-moss-600 transition-colors hover:border-moss-600 focus-visible:ring-2 focus-visible:ring-leaf-500 focus-visible:outline-none"
            >
              Указать на карте
            </Link>
          </div>
          {locationMessage === 'success' && (
            <p role="status" className="text-sm text-moss-600">
              Точка обновлена
            </p>
          )}
          {locationMessage === 'error' && (
            <p role="alert" className="text-sm text-terracotta-600">
              Не удалось определить местоположение
            </p>
          )}
        </Section>

        <Section title="Радиус поиска">
          <FilterRadioGroup
            label="Радиус поиска"
            options={RADIUS_OPTIONS.map((radius) => ({ value: radius, label: `${radius} км` }))}
            value={working.radiusKm}
            onChange={(radiusKm) => update({ radiusKm })}
          />
        </Section>

        <Section title="Цена">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Цена от" htmlFor="filters-min-price">
              <Input
                id="filters-min-price"
                type="number"
                min={0}
                inputMode="numeric"
                value={working.minPrice ?? ''}
                onChange={(event) => setMinPrice(event.target.value)}
              />
            </Field>
            <Field label="Цена до" htmlFor="filters-max-price">
              <Input
                id="filters-max-price"
                type="number"
                min={0}
                inputMode="numeric"
                value={working.maxPrice ?? ''}
                onChange={(event) => setMaxPrice(event.target.value)}
              />
            </Field>
          </div>
        </Section>

        <Section title="Порода">
          <FilterRadioGroup
            label="Порода"
            options={[
              { value: null as string | null, label: 'Любая' },
              ...TREE_TYPES.map((tree) => ({ value: tree as string | null, label: tree })),
            ]}
            value={working.treeType ?? null}
            onChange={(treeType) => update({ treeType })}
          />
        </Section>

        <Section title="Высота дерева">
          <FilterRadioGroup
            label="Высота"
            options={HEIGHT_OPTIONS}
            value={working.maxHeight ?? null}
            onChange={(maxHeight) => update({ maxHeight })}
          />
        </Section>

        <Section title="Сортировка">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Сортировать" htmlFor="filters-sort-by">
              <select
                id="filters-sort-by"
                className={selectClasses}
                value={working.sortBy}
                onChange={(event) => update({ sortBy: event.target.value as SortField })}
              >
                {SORT_FIELDS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Порядок" htmlFor="filters-sort-order">
              <select
                id="filters-sort-order"
                className={selectClasses}
                value={working.sortOrder}
                onChange={(event) => update({ sortOrder: event.target.value as SortOrder })}
              >
                {SORT_ORDERS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        </Section>
      </div>

      <div className="sticky bottom-0 flex gap-2 border-t border-line bg-card px-4 py-3">
        <Button variant="ghost" onClick={handleReset}>
          Сбросить
        </Button>
        <Button className="flex-1" onClick={handleApply}>
          {applyLabel}
        </Button>
      </div>
    </Modal>
  )
}
