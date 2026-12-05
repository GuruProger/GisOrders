import { useCallback, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'

import {
  closeOrder,
  deleteOrder,
  fetchAdminOrders,
  type AdminOrderFilters,
} from '@/api/orders'
import { qk } from '@/api/queryKeys'
import type { OrderStatus } from '@/api/types'
import { useSession } from '@/features/auth/session'
import { useToast } from '@/app/providers'
import { formatShortDate } from '@/shared/lib/format'
import { Badge } from '@/shared/ui/Badge'
import { Button } from '@/shared/ui/Button'
import { Card } from '@/shared/ui/Card'
import { ConfirmDialog } from '@/shared/ui/ConfirmDialog'
import { EmptyState } from '@/shared/ui/EmptyState'
import { Field } from '@/shared/ui/Field'
import { Input } from '@/shared/ui/Input'
import Table, { TableHeader, TableRow, TableCell } from '@/shared/ui/Table'

const PAGE_SIZE = 20

const STATUS_OPTIONS: Array<{ value: OrderStatus | ''; label: string }> = [
  { value: '', label: 'Все' },
  { value: 'open', label: 'Открыт' },
  { value: 'assigned', label: 'В работе' },
  { value: 'completed', label: 'Завершён' },
  { value: 'closed', label: 'Закрыт' },
]

interface ConfirmState {
  id: number
  action: 'close' | 'delete'
  orderTitle: string
}

export function AdminOrdersPage() {
  const user = useSession((state) => state.user)
  const status = useSession((state) => state.status)
  const toast = useToast()

  const [filters, setFilters] = useState<AdminOrderFilters>({
    page: 1,
    per_page: PAGE_SIZE,
  })
  const [pendingId, setPendingId] = useState<number | null>(null)
  const [confirm, setConfirm] = useState<ConfirmState | null>(null)
  const [closeReason, setCloseReason] = useState('')

  const isAdmin = user?.is_admin === true

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: qk.orders.admin(filters),
    queryFn: () => fetchAdminOrders(filters),
    staleTime: 60_000,
    enabled: isAdmin,
    // Keep the filters and rows mounted while a new page/filter is fetched;
    // otherwise the search input unmounts on every keystroke.
    placeholderData: keepPreviousData,
  })

  const handleClose = useCallback(
    async (id: number, reason: string) => {
      setPendingId(id)
      try {
        const trimmed = reason.trim()
        await closeOrder(id, trimmed === '' ? undefined : trimmed)
        toast.show('Заказ закрыт')
        setConfirm(null)
        setCloseReason('')
        await refetch()
      } catch {
        toast.show('Не удалось закрыть заказ')
      } finally {
        setPendingId(null)
      }
    },
    [refetch, toast],
  )

  const handleDelete = useCallback(
    async (id: number) => {
      setPendingId(id)
      try {
        await deleteOrder(id)
        toast.show('Заказ удалён')
        setConfirm(null)
        await refetch()
      } catch {
        toast.show('Не удалось удалить заказ')
      } finally {
        setPendingId(null)
      }
    },
    [refetch, toast],
  )

  if (status === 'loading') {
    return <Card>Загрузка сессии…</Card>
  }

  if (!user?.is_admin) {
    return (
      <Card>
        <h2 className="mb-4 text-xl font-semibold text-forest-900">
          Заказы админ-панели
        </h2>
        <p className="text-muted-strong">
          Доступ запрещён: страница доступна только администраторам.
        </p>
      </Card>
    )
  }

  if (isLoading) {
    return <Card>Загрузка заказов…</Card>
  }

  if (error) {
    return (
      <Card className="p-4">
        <h2 className="mb-2 text-xl font-semibold text-forest-900">
          Заказы админ-панели
        </h2>
        <p className="text-muted-strong">Не удалось загрузить заказы.</p>
        <Button className="mt-3" variant="secondary" onClick={() => void refetch()}>
          Повторить
        </Button>
      </Card>
    )
  }

  const orders = data?.orders ?? []
  const total = data?.total ?? 0
  const page = filters.page ?? 1
  const perPage = filters.per_page ?? PAGE_SIZE

  return (
    <Card>
      <div className="flex flex-col gap-4">
        <h2 className="text-xl font-semibold text-forest-900">
          Заказы админ-панели
        </h2>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <Field label="Статус" htmlFor="admin-order-status">
            <select
              id="admin-order-status"
              value={filters.status ?? ''}
              onChange={(event) => {
                const value = event.target.value
                setFilters({
                  ...filters,
                  page: 1,
                  status: value === '' ? undefined : (value as OrderStatus),
                })
              }}
              className="min-h-11 w-full rounded-xl border border-line bg-card px-3 text-base text-forest-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-leaf-500"
            >
              {STATUS_OPTIONS.map((option) => (
                <option key={option.value || 'all'} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </Field>

          <Field label="Поиск" htmlFor="admin-order-search">
            <Input
              id="admin-order-search"
              placeholder="Название или описание"
              value={filters.search ?? ''}
              onChange={(event) => {
                setFilters({ ...filters, page: 1, search: event.target.value })
              }}
            />
          </Field>
        </div>

        {orders.length === 0 ? (
          <EmptyState
            title="Заказов нет"
            description="По заданным фильтрам заказы не найдены."
          />
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableCell>ID</TableCell>
                  <TableCell>Название</TableCell>
                  <TableCell>Статус</TableCell>
                  <TableCell>Создан</TableCell>
                  <TableCell>Закрыт</TableCell>
                  <TableCell>Клиент</TableCell>
                  <TableCell>Отклики</TableCell>
                  <TableCell className="text-right">Действия</TableCell>
                </TableRow>
              </TableHeader>

              {orders.map((order) => {
                const canClose = order.status !== 'closed'

                return (
                  <TableRow key={order.id}>
                    <TableCell>{order.id}</TableCell>
                    <TableCell>{order.title}</TableCell>
                    <TableCell>
                      <Badge status={order.status} />
                    </TableCell>
                    <TableCell>{formatShortDate(order.created_at)}</TableCell>
                    <TableCell>
                      {order.closed_at ? formatShortDate(order.closed_at) : '—'}
                    </TableCell>
                    <TableCell>{order.customer_id}</TableCell>
                    <TableCell>{order.proposals_count}</TableCell>
                    <TableCell className="text-right">
                      <div className="flex flex-wrap justify-end gap-2">
                        <Link
                          to={`/orders/${order.id}/edit`}
                          className="inline-flex min-h-11 items-center justify-center rounded-xl border border-line px-3 text-sm font-medium text-moss-600 transition-colors hover:bg-sage-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-leaf-500"
                        >
                          Редактировать
                        </Link>

                        <Button
                          variant="ghost"
                          size="sm"
                          loading={pendingId === order.id}
                          disabled={!canClose || pendingId !== null}
                          onClick={() => {
                            setCloseReason('')
                            setConfirm({
                              id: order.id,
                              action: 'close',
                              orderTitle: order.title,
                            })
                          }}
                        >
                          Закрыть
                        </Button>

                        <Button
                          variant="danger"
                          size="sm"
                          loading={pendingId === order.id}
                          disabled={pendingId !== null}
                          onClick={() =>
                            setConfirm({
                              id: order.id,
                              action: 'delete',
                              orderTitle: order.title,
                            })
                          }
                        >
                          Удалить
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })}
            </Table>

            <div className="mt-4 flex items-center justify-between text-sm text-muted-strong">
              <span>
                Показано {orders.length} из {total}
              </span>
              <div className="flex gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={page <= 1 || pendingId !== null}
                  onClick={() => setFilters({ ...filters, page: page - 1 })}
                >
                  Назад
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={page * perPage >= total || pendingId !== null}
                  onClick={() => setFilters({ ...filters, page: page + 1 })}
                >
                  Вперёд
                </Button>
              </div>
            </div>
          </>
        )}
      </div>

      <ConfirmDialog
        open={confirm?.action === 'close'}
        title="Закрыть заказ?"
        description={
          <div className="flex flex-col gap-2">
            <p>
              Заказ
              {confirm ? ` «${confirm.orderTitle}»` : ''} будет закрыт. Причина
              необязательна.
            </p>
            <label
              htmlFor="admin-close-reason"
              className="text-sm font-medium text-forest-900"
            >
              Причина закрытия
            </label>
            <Input
              id="admin-close-reason"
              value={closeReason}
              placeholder="Необязательно"
              onChange={(event) => setCloseReason(event.target.value)}
            />
          </div>
        }
        confirmLabel="Закрыть заказ"
        pending={confirm !== null && pendingId === confirm.id}
        onConfirm={() => {
          if (confirm) void handleClose(confirm.id, closeReason)
        }}
        onCancel={() => {
          if (pendingId !== null) return
          setConfirm(null)
          setCloseReason('')
        }}
      />

      <ConfirmDialog
        open={confirm?.action === 'delete'}
        title="Удалить заказ?"
        description={
          confirm
            ? `Заказ «${confirm.orderTitle}» будет удалён без возможности восстановления.`
            : undefined
        }
        confirmLabel="Удалить"
        tone="danger"
        pending={confirm !== null && pendingId === confirm.id}
        onConfirm={() => {
          if (confirm) void handleDelete(confirm.id)
        }}
        onCancel={() => {
          if (pendingId !== null) return
          setConfirm(null)
        }}
      />
    </Card>
  )
}
