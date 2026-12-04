import { cn } from '@/shared/lib/cn'

export type TableVariant = 'default' | 'striped' | 'hover'

const defaultVariants: Record<TableVariant, string> = {
  default: 'w-full',
  striped: 'w-full odd:bg-sage-50 even:bg-white',
  hover: 'w-full hover:bg-sage-100',
}

export interface TableHeaderCellProps {
  className?: string
}

export interface TableRowProps {
  className?: string
}

export interface TableCellProps {
  className?: string
}

function TableHeader({ className, children, variant = 'default' }: {
  className?: string
  children: React.ReactNode
  variant?: TableVariant
}) {
  return (
    <thead className={cn(
      'border-b bg-sage-50',
      defaultVariants[variant],
      className,
    )}>
      {children}
    </thead>
  )
}

function TableRow({ className, children, variant = 'default' }: {
  className?: string
  children: React.ReactNode
  variant?: TableVariant
}) {
  return (
    <tr className={cn(
      'transition-colors',
      defaultVariants[variant],
      className,
    )}>
      {children}
    </tr>
  )
}

function TableCell({ className, children }: {
  className?: string
  children: React.ReactNode
}) {
  return (
    <td className={cn(
      'p-3 text-sm text-forest-900',
      className,
    )}>
      {children}
    </td>
  )
}

/** `<table>` обёртка для `TableHeader`/`TableRow`/`TableCell`, принимает children. */
export default function Table({ className, children }: {
  className?: string
  children: React.ReactNode
}) {
  return (
    <table className={cn('w-full border-collapse', className)}>
      {children}
    </table>
  )
}

export { TableHeader, TableRow, TableCell }
