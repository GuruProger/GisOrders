import { createContext, useContext, type ReactNode } from 'react'
import { cn } from '@/shared/lib/cn'

export type TableVariant = 'default' | 'striped' | 'hover'

const defaultVariants: Record<TableVariant, string> = {
  default: 'w-full',
  striped: 'w-full odd:bg-sage-50 even:bg-white',
  hover: 'w-full hover:bg-sage-100',
}

export interface TableHeaderCellProps {
  className?: string
  children?: ReactNode
}

export interface TableRowProps {
  className?: string
  children?: ReactNode
}

export interface TableCellProps {
  className?: string
  children?: ReactNode
  /** Defaults to `col` for header cells; body cells ignore it. */
  scope?: 'col' | 'row'
}

/** True while rendering cells inside `TableHeader`, so `TableCell` emits `<th>`. */
const TableHeaderContext = createContext(false)

function TableHeader({ className, children, variant = 'default' }: {
  className?: string
  children: ReactNode
  variant?: TableVariant
}) {
  return (
    <thead className={cn(
      'border-b bg-sage-50',
      defaultVariants[variant],
      className,
    )}>
      <TableHeaderContext.Provider value={true}>{children}</TableHeaderContext.Provider>
    </thead>
  )
}

function TableRow({ className, children, variant = 'default' }: {
  className?: string
  children: ReactNode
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

function TableCell({ className, children, scope = 'col' }: TableCellProps) {
  const inHeader = useContext(TableHeaderContext)

  if (inHeader) {
    return (
      <th
        scope={scope}
        className={cn(
          'p-3 text-left text-sm font-semibold text-forest-900',
          className,
        )}
      >
        {children}
      </th>
    )
  }

  return (
    <td className={cn(
      'p-3 text-sm text-forest-900',
      className,
    )}>
      {children}
    </td>
  )
}

/**
 * `<table>` обёртка для `TableHeader`/`TableRow`/`TableCell`. Горизонтальная
 * прокрутка на узких экранах сохраняет читаемость колонок.
 */
export default function Table({ className, children }: {
  className?: string
  children: ReactNode
}) {
  return (
    <div className="w-full overflow-x-auto">
      <table className={cn('w-full min-w-[40rem] border-collapse', className)}>
        {children}
      </table>
    </div>
  )
}

export { TableHeader, TableRow, TableCell }
