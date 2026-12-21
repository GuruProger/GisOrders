import { useState } from 'react'
import { Link } from 'react-router'
import type { Order } from '@/api/types'
import { distanceKm, formatDistance, type Point } from '@/entities/order/lib/distance'
import { cn } from '@/shared/lib/cn'
import { formatDeadline, formatMoney } from '@/shared/lib/format'
import { plural } from '@/shared/lib/plural'
import { Button } from '@/shared/ui/Button'
import { Card } from '@/shared/ui/Card'

export interface OrderCardProps {
  order: Order
  userPoint: Point
  onClick?: () => void
  /** When set, the card body becomes a router link to the order details. */
  to?: string
  selected?: boolean
  /** Optional response action shown beside the card (used on the map screen). */
  onRespond?: () => void
  /** Keep the document outline sequential: feed cards follow the page h1. */
  headingLevel?: 2 | 3
}

const PROPOSAL_FORMS: [string, string, string] = ['отклик', 'отклика', 'откликов']

/**
 * Broadleaf species get a round crown; everything else keeps the conifer
 * silhouette, so the feed no longer shows one and the same icon for every tree.
 */
const BROADLEAF_TYPES = new Set([
  'берёза',
  'дуб',
  'липа',
  'клён',
  'тополь',
  'осина',
  'ольха',
  'ива',
  'ясень',
  'вяз',
  'яблоня',
  'вишня',
  'слива',
  'груша',
  'черёмуха',
  'рябина',
])

function TreeGlyph({ type }: { type: string }) {
  const broadleaf = BROADLEAF_TYPES.has(type.trim().toLowerCase())

  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-5"
      aria-hidden="true"
      data-tree-shape={broadleaf ? 'broadleaf' : 'conifer'}
    >
      {broadleaf ? (
        <>
          <circle cx="12" cy="9" r="5.5" />
          <path d="M12 14.5V21" />
          <path d="m12 17.5 2.5-1.5M12 16l-2.5-1.5" />
        </>
      ) : (
        <>
          <path d="M12 3 7 10h3l-3 5h10l-3-5h3L12 3Z" />
          <path d="M12 15v6" />
        </>
      )}
    </svg>
  )
}

const bodyClasses =
  'flex min-h-16 w-full flex-col rounded-xl p-4 text-left transition-colors hover:bg-sage-100/60 focus-visible:ring-2 focus-visible:ring-leaf-500 focus-visible:ring-inset focus-visible:outline-none'

/** Feed list item: title, distance/deadline/species, status, price, proposals. */
export function OrderCard({
  order,
  userPoint,
  onClick,
  to,
  selected = false,
  onRespond,
  headingLevel = 3,
}: OrderCardProps) {
  const [failedPhoto, setFailedPhoto] = useState<string | null>(null)
  const HeadingTag = headingLevel === 2 ? 'h2' : 'h3'

  const photo = order.photos?.[0]
  const distance = formatDistance(distanceKm(userPoint, { lat: order.lat, lon: order.lon }))
  const deadline = formatDeadline(order.deadline)
  const price = order.max_price ?? order.min_price

  const content = (
    <div className="flex flex-col gap-3">
      <div className="flex items-start gap-3">
        <span className="relative flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-sage-100 text-muted-strong">
          <span className="absolute inset-0 grid place-items-center">
            <TreeGlyph type={order.tree_type} />
          </span>
          {photo !== undefined && failedPhoto !== photo ? (
            <img
              src={photo}
              alt=""
              loading="lazy"
              decoding="async"
              className="relative size-11 object-cover"
              onError={() => setFailedPhoto(photo)}
            />
          ) : null}
        </span>
        <div className="min-w-0 flex-1">
          <HeadingTag className="line-clamp-2 text-base font-semibold text-forest-900">
            {order.title}
          </HeadingTag>
          <p className="mt-1 truncate text-sm text-muted-strong">
            <span>{distance}</span> · <span>{deadline}</span> · {order.tree_type},{' '}
            {order.tree_height} м
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2">
        {order.proposals_count === 0 ? (
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-moss-600">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-leaf-500" />
            Новый
          </span>
        ) : (
          <span className="text-xs text-muted-strong">
            {order.proposals_count} {plural(order.proposals_count, PROPOSAL_FORMS)}
          </span>
        )}
        {price === null ? (
          <span className="ml-auto text-xs font-medium text-muted">Цена не указана</span>
        ) : (
          <span className="ml-auto text-base font-semibold text-forest-900 tabular-nums">
            {formatMoney(price)}
          </span>
        )}
      </div>
    </div>
  )

  return (
    <div role="listitem">
      <Card className={cn('overflow-hidden', selected && 'ring-2 ring-moss-600')}>
        {to !== undefined ? (
          <Link to={to} onClick={onClick} className={bodyClasses}>
            {content}
          </Link>
        ) : onClick ? (
          <button type="button" onClick={onClick} className={bodyClasses}>
            {content}
          </button>
        ) : (
          <div className="p-4">{content}</div>
        )}
        {onRespond && (
          <div className="px-4 pb-4">
            <Button size="sm" className="w-full" onClick={onRespond}>
              Откликнуться
            </Button>
          </div>
        )}
      </Card>
    </div>
  )
}
