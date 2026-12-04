import { useQuery } from '@tanstack/react-query'

import { Badge } from '@/shared/ui/Badge'
import { Card } from '@/shared/ui/Card'
import Table, { TableHeader, TableRow, TableCell } from '@/shared/ui/Table'

import { fetchAdminOrders } from '@/api/orders'
import { useSession } from '@/features/auth/session'
import { useToast } from '@/app/providers'

export function AdminOrdersPage() {
  const user = useSession((state) => state.user)
  const status = useSession((state) => state.status)
  const toast = useToast()

  if (status === 'loading') {
    return <Card>Загрузка сессии…</Card>
  }

  if (!user?.is_admin) {
    return (
      <Card>
        <h2 className="text-xl font-semibold text-forest-900 mb-4">
          Заказы админ-панели
        </h2>
        <p className="text-muted-strong">
          Доступ запрещён: страница доступна только администраторам.
        </p>
      </Card>
    )
  }

  const { data, isLoading, error } = useQuery({
    queryKey: ['admin-orders'],
    queryFn: fetchAdminOrders,
    staleTime: 60_000,
  })

  if (isLoading) {
    return <Card>Загрузка заказов…</Card>
  }

  if (error) {
    toast.show('Ошибка загрузки заказов')
    return null
  }

  return (
    <Card>
      <h2 className="text-xl font-semibold text-forest-900 mb-4">
        Заказы админ-панели
      </h2>

      {data && data.length === 0 && (
        <p className="text-muted-strong">Заказов нет</p>
      )}

      {data && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableCell>ID</TableCell>
              <TableCell>Название</TableCell>
              <TableCell>Статус</TableCell>
              <TableCell>Создан</TableCell>
              <TableCell>Закрыт</TableCell>
              <TableCell>Исполнитель</TableCell>
              <TableCell>Подтвержден</TableCell>
              <TableCell>Причина</TableCell>
            </TableRow>
          </TableHeader>

          {data.map((order) => (
            <TableRow key={order.id}>
              <TableCell>{order.id}</TableCell>
              <TableCell>{order.title}</TableCell>
              <TableCell>
                <Badge status={order.status} />
              </TableCell>
              <TableCell>{order.created_at}</TableCell>
              <TableCell>{order.closed_at || '—'}</TableCell>
              <TableCell>{order.accepted_proposal_id ?? '—'}</TableCell>
              <TableCell>
                {order.executor_confirmed_at ? (
                  <span>{new Date(order.executor_confirmed_at).toLocaleDateString()}</span>
                ) : (
                  '—'
                )}
              </TableCell>
              <TableCell>{order.cancellation_reason || '—'}</TableCell>
            </TableRow>
          ))}
        </Table>
      )}
    </Card>
  )
}
