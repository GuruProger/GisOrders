import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'

import { fetchAdminStats } from '@/api/admin'
import { qk } from '@/api/queryKeys'
import { useSession } from '@/features/auth/session'
import { Button } from '@/shared/ui/Button'
import { Card } from '@/shared/ui/Card'

function StatTile({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-lg bg-sage-50 px-3 py-2">
      <span className="text-xs font-medium tracking-wide text-muted uppercase">{label}</span>
      <span className="text-xl font-semibold text-forest-900 tabular-nums">{value}</span>
    </div>
  )
}

function StatSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card className="p-4">
      <h2 className="mb-3 text-lg font-semibold text-forest-900">{title}</h2>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{children}</div>
    </Card>
  )
}

/** Admin overview: aggregate counters for users, orders, proposals and chats. */
export function AdminDashboardPage() {
  const user = useSession((state) => state.user)
  const status = useSession((state) => state.status)
  const isAdmin = user?.is_admin === true

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: qk.admin.stats(),
    queryFn: fetchAdminStats,
    staleTime: 60_000,
    enabled: isAdmin,
  })

  if (status === 'loading') {
    return <Card>Загрузка сессии…</Card>
  }

  if (!user?.is_admin) {
    return (
      <Card>
        <h1 className="mb-4 text-xl font-semibold text-forest-900">Дашборд</h1>
        <p className="text-muted-strong">
          Доступ запрещён: страница доступна только администраторам.
        </p>
      </Card>
    )
  }

  if (isLoading) {
    return <Card>Загрузка статистики…</Card>
  }

  if (error || !data) {
    return (
      <Card className="p-4">
        <h1 className="mb-2 text-xl font-semibold text-forest-900">Дашборд</h1>
        <p className="text-muted-strong">Не удалось загрузить статистику.</p>
        <Button className="mt-3" variant="secondary" onClick={() => void refetch()}>
          Повторить
        </Button>
      </Card>
    )
  }

  return (
    <section className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold text-forest-900">Дашборд</h1>

      <StatSection title="Пользователи">
        <StatTile label="Всего" value={data.users.total} />
        <StatTile label="Активные" value={data.users.active} />
        <StatTile label="Заблокированные" value={data.users.blocked} />
        <StatTile label="Администраторы" value={data.users.admins} />
      </StatSection>

      <StatSection title="Заказы">
        <StatTile label="Всего" value={data.orders.total} />
        <StatTile label="Открытые" value={data.orders.open} />
        <StatTile label="В работе" value={data.orders.assigned} />
        <StatTile label="Завершённые" value={data.orders.completed} />
        <StatTile label="Закрытые" value={data.orders.closed} />
      </StatSection>

      <StatSection title="Отклики">
        <StatTile label="Всего" value={data.proposals.total} />
        <StatTile label="Ожидают" value={data.proposals.pending} />
        <StatTile label="Приняты" value={data.proposals.accepted} />
        <StatTile label="Отклонены" value={data.proposals.rejected} />
      </StatSection>

      <StatSection title="Чаты">
        <StatTile label="Всего" value={data.chats.total} />
        <StatTile label="Активные" value={data.chats.active} />
        <StatTile label="Неактивные" value={data.chats.inactive} />
      </StatSection>

      <StatSection title="Сообщения">
        <StatTile label="Всего" value={data.messages.total} />
        <StatTile label="Непрочитанные" value={data.messages.unread} />
      </StatSection>
    </section>
  )
}
