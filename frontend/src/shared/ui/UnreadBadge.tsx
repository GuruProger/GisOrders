import { cn } from '@/shared/lib/cn'
import { plural } from '@/shared/lib/plural'

export interface UnreadBadgeProps {
  count: number
  className?: string
}

/**
 * Small numeric counter for unread messages. It is intentionally separate from
 * the status `Badge`: it renders nothing at zero and never carries a label.
 */
export function UnreadBadge({ count, className }: UnreadBadgeProps) {
  if (count <= 0) return null

  return (
    <span
      role="status"
      aria-label={`${count} ${plural(count, ['непрочитанное', 'непрочитанных', 'непрочитанных'])}`}
      className={cn(
        'inline-flex min-w-5 items-center justify-center rounded-full bg-moss-600 px-1.5 text-xs font-semibold leading-5 text-white tabular-nums',
        className,
      )}
    >
      {count > 99 ? '99+' : count}
    </span>
  )
}
