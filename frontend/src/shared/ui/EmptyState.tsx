import type { ReactNode } from 'react'
import { cn } from '@/shared/lib/cn'

export interface EmptyStateProps {
  title: string
  description?: string
  /** Heading element for the title; defaults to `h2` to avoid a second `h1`. */
  titleAs?: 'h1' | 'h2' | 'h3'
  /** Defaults to a simple inline illustration. */
  icon?: ReactNode
  /** Optional call to action, usually a `Button`. */
  action?: ReactNode
  className?: string
}

function DefaultIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-9"
    >
      <path d="M4 20h16" />
      <path d="M12 4v4" />
      <path d="M12 8c-3 0-5 2-5 5h10c0-3-2-5-5-5Z" />
    </svg>
  )
}

/** Empty list state: icon, title heading, description and an optional action. */
export function EmptyState({
  title,
  description,
  titleAs = 'h2',
  icon,
  action,
  className,
}: EmptyStateProps) {
  const Heading = titleAs

  return (
    <div className={cn('flex flex-col items-center gap-3 px-6 py-12 text-center', className)}>
      <span
        aria-hidden="true"
        className="grid size-16 place-items-center rounded-full bg-sage-100 text-moss-600"
      >
        {icon ?? <DefaultIcon />}
      </span>
      <Heading className="text-base font-semibold text-forest-900">{title}</Heading>
      {description && <p className="max-w-xs text-sm text-muted-strong">{description}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}
