import { useEffect, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { format } from 'date-fns'

import { Button } from '@/shared/ui/Button'
import { Card } from '@/shared/ui/Card'
import { EmptyState } from '@/shared/ui/EmptyState'
import { Field } from '@/shared/ui/Field'
import { Input } from '@/shared/ui/Input'
import Table, { TableHeader, TableRow, TableCell } from '@/shared/ui/Table'

import { fetchAuditLog } from '@/api/audit'
import { qk } from '@/api/queryKeys'
import type { AdminAuditEntry, AdminAuditFilters } from '@/api/types'
import { useSession } from '@/features/auth/session'
import { useToast } from '@/app/providers'

const PAGE_SIZE = 20

const TARGET_LABELS: Record<string, string> = {
  user: 'Пользователь',
  order: 'Заказ',
  proposal: 'Отклик',
}

function formatTimestamp(iso: string): string {
  return format(new Date(iso), 'dd.MM.yyyy HH:mm')
}

/** Renders only the whitelisted change metadata sent by the backend. */
function formatChanges(changes: Record<string, unknown> | null): string {
  if (!changes) return '—'

  const parts: string[] = []
  for (const [key, value] of Object.entries(changes)) {
    if (key === 'fields' && Array.isArray(value)) {
      for (const item of value) parts.push(String(item))
      continue
    }
    if (value && typeof value === 'object' && 'from' in value && 'to' in value) {
      const transition = value as { from: unknown; to: unknown }
      parts.push(`${key}: ${String(transition.from)} → ${String(transition.to)}`)
      continue
    }
    parts.push(key)
  }
  return parts.length > 0 ? parts.join(', ') : '—'
}

function targetLabel(entry: AdminAuditEntry): string {
  const type = TARGET_LABELS[entry.target_type] ?? entry.target_type
  return entry.target_id === null ? type : `${type} #${entry.target_id}`
}

export function AdminAuditPage() {
  const user = useSession((state) => state.user)
  const status = useSession((state) => state.status)
  const toast = useToast()

  const [filters, setFilters] = useState<AdminAuditFilters>({
    page: 1,
    per_page: PAGE_SIZE,
  })

  const isAdmin = status === 'authenticated' && (user?.is_admin ?? false)

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: qk.admin.audit(filters),
    queryFn: () => fetchAuditLog(filters),
    staleTime: 60_000,
    enabled: isAdmin,
    placeholderData: keepPreviousData,
  })

  useEffect(() => {
    if (error) toast.show('Ошибка загрузки журнала действий')
  }, [error, toast])

  if (status === 'loading') {
    return <Card>Загрузка сессии…</Card>
  }

  if (!user?.is_admin) {
    return (
      <Card>
        <h2 className="mb-4 text-xl font-semibold text-forest-900">Журнал действий</h2>
        <p className="text-muted-strong">
          Доступ запрещён: страница доступна только администраторам.
        </p>
      </Card>
    )
  }

  if (isLoading) {
    return <Card>Загрузка журнала…</Card>
  }

  if (error) {
    return (
      <Card className="p-4">
        <h2 className="mb-2 text-xl font-semibold text-forest-900">Журнал действий</h2>
        <p className="text-muted-strong">Не удалось загрузить журнал действий.</p>
        <Button className="mt-3" variant="secondary" onClick={() => void refetch()}>
          Повторить
        </Button>
      </Card>
    )
  }

  const entries = data?.entries ?? []
  const total = data?.total ?? 0

  return (
    <Card>
      <div className="flex flex-col gap-4">
        <h2 className="text-xl font-semibold text-forest-900">Журнал действий</h2>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Действие" htmlFor="audit-action">
            <Input
              id="audit-action"
              placeholder="например, user.block"
              value={filters.action ?? ''}
              onChange={(e) => {
                setFilters({ ...filters, page: 1, action: e.target.value || undefined })
              }}
            />
          </Field>

          <Field label="Тип объекта" htmlFor="audit-target-type">
            <select
              id="audit-target-type"
              value={filters.target_type ?? ''}
              onChange={(e) => {
                setFilters({
                  ...filters,
                  page: 1,
                  target_type: e.target.value || undefined,
                })
              }}
              className="min-h-11 w-full rounded-xl border border-line bg-card px-3 text-base text-forest-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-leaf-500"
            >
              <option value="">Все</option>
              <option value="user">Пользователь</option>
              <option value="order">Заказ</option>
              <option value="proposal">Отклик</option>
            </select>
          </Field>

          <Field label="ID администратора" htmlFor="audit-actor-id">
            <Input
              id="audit-actor-id"
              type="number"
              min={1}
              placeholder="Любой"
              value={filters.actor_id ?? ''}
              onChange={(e) => {
                const value = e.target.value
                setFilters({
                  ...filters,
                  page: 1,
                  actor_id: value === '' ? undefined : Number(value),
                })
              }}
            />
          </Field>

          <Field label="С даты" htmlFor="audit-date-from">
            <Input
              id="audit-date-from"
              type="date"
              value={filters.date_from ?? ''}
              onChange={(e) => {
                setFilters({
                  ...filters,
                  page: 1,
                  date_from: e.target.value || undefined,
                })
              }}
            />
          </Field>

          <Field label="По дату" htmlFor="audit-date-to">
            <Input
              id="audit-date-to"
              type="date"
              value={filters.date_to ?? ''}
              onChange={(e) => {
                setFilters({
                  ...filters,
                  page: 1,
                  date_to: e.target.value || undefined,
                })
              }}
            />
          </Field>

          <Field label="Порядок" htmlFor="audit-sort">
            <select
              id="audit-sort"
              value={filters.sort_order ?? 'desc'}
              onChange={(e) => {
                setFilters({
                  ...filters,
                  page: 1,
                  sort_order: e.target.value === 'asc' ? 'asc' : 'desc',
                })
              }}
              className="min-h-11 w-full rounded-xl border border-line bg-card px-3 text-base text-forest-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-leaf-500"
            >
              <option value="desc">Сначала новые</option>
              <option value="asc">Сначала старые</option>
            </select>
          </Field>
        </div>

        {entries.length === 0 ? (
          <EmptyState
            title="Записей нет"
            description="По заданным фильтрам записи журнала не найдены."
          />
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableCell>Дата</TableCell>
                  <TableCell>Администратор</TableCell>
                  <TableCell>Действие</TableCell>
                  <TableCell>Объект</TableCell>
                  <TableCell>Изменения</TableCell>
                </TableRow>
              </TableHeader>
              {entries.map((entry) => (
                <TableRow key={entry.id}>
                  <TableCell className="whitespace-nowrap">
                    {formatTimestamp(entry.created_at)}
                  </TableCell>
                  <TableCell>
                    <span className="font-medium">{entry.actor_username}</span>
                    <span className="ml-2 text-xs text-muted">
                      {entry.actor_id === null ? 'CLI' : `#${entry.actor_id}`}
                    </span>
                  </TableCell>
                  <TableCell className="font-mono text-xs">{entry.action}</TableCell>
                  <TableCell>
                    <span>{targetLabel(entry)}</span>
                    {entry.target_label && (
                      <span className="ml-2 text-xs text-muted">{entry.target_label}</span>
                    )}
                  </TableCell>
                  <TableCell className="text-xs text-muted-strong">
                    {formatChanges(entry.changes)}
                  </TableCell>
                </TableRow>
              ))}
            </Table>
          </>
        )}

        <div className="flex items-center justify-between text-sm text-muted-strong">
          <span>
            Показано {entries.length} из {total}
          </span>
          <div className="flex gap-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={(filters.page ?? 1) <= 1}
              onClick={() => setFilters({ ...filters, page: (filters.page ?? 1) - 1 })}
            >
              Назад
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={(filters.page ?? 1) * (filters.per_page ?? PAGE_SIZE) >= total}
              onClick={() => setFilters({ ...filters, page: (filters.page ?? 1) + 1 })}
            >
              Вперёд
            </Button>
          </div>
        </div>
      </div>
    </Card>
  )
}
