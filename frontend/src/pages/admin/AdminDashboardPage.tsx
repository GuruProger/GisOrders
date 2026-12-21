import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'

import { fetchAdminStats } from '@/api/admin'
import { qk } from '@/api/queryKeys'
import type { AdminStatsOrderDay } from '@/api/types'
import { cn } from '@/shared/lib/cn'
import { formatDayLabel } from '@/shared/lib/format'
import { Button } from '@/shared/ui/Button'
import { Card } from '@/shared/ui/Card'
import { AdminPageState, useAdminAccess } from './admin-access'

function StatTile({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex min-w-0 flex-1 basis-[calc(50%-0.25rem)] flex-col gap-1 rounded-xl border border-line bg-sage-50 px-3 py-3 sm:basis-[calc(33.333%-0.5rem)]">
      <span className="text-sm font-medium text-muted-strong">{label}</span>
      <span className="text-2xl leading-tight font-semibold text-forest-900 tabular-nums">
        {value}
      </span>
    </div>
  )
}

function StatSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card className="p-4">
      <h2 className="mb-3 text-lg font-semibold text-forest-900">{title}</h2>
      <div className="flex flex-wrap gap-2">{children}</div>
    </Card>
  )
}

/** Lightweight CSS bar chart of orders created per day. */
function OrderDynamics({ days }: { days: AdminStatsOrderDay[] }) {
  if (days.length === 0) return null

  const first = days[0]
  const last = days[days.length - 1]
  if (!first || !last) return null

  const max = Math.max(1, ...days.map((day) => day.created))
  const peak = Math.max(...days.map((day) => day.created))
  const total = days.reduce((sum, day) => sum + day.created, 0)
  const middle = days[Math.floor(days.length / 2)] ?? last

  return (
    <Card className="p-4">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="text-lg font-semibold text-forest-900">Динамика заказов</h2>
        <span className="text-sm text-muted-strong">
          за 14 дней: <span className="font-semibold text-forest-900 tabular-nums">{total}</span>
        </span>
      </div>

      <div className="relative h-32 sm:h-40">
        {/* Four horizontal grid lines give the empty baseline a scale. */}
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 flex flex-col justify-between">
          {[0, 1, 2, 3].map((line) => (
            <span key={line} className="h-px w-full bg-line" />
          ))}
        </div>

        <ul
          aria-label="Создано заказов по дням за последние 14 дней"
          className="relative flex h-full list-none items-end gap-0.5 p-0 sm:gap-1"
        >
          {days.map((day) => (
            <li
              key={day.date}
              className="flex h-full min-w-0 flex-1 flex-col justify-end"
              title={`${formatDayLabel(day.date)}: ${day.created}`}
            >
              <span className="sr-only">{`${formatDayLabel(day.date)}: ${day.created}`}</span>
              <div
                aria-hidden="true"
                className={cn(
                  'w-full rounded-t-sm',
                  day.created > 0 ? 'bg-leaf-500' : 'bg-line',
                )}
                style={{
                  height:
                    day.created > 0
                      ? `${Math.max(6, Math.round((day.created / max) * 100))}%`
                      : '2px',
                }}
              />
            </li>
          ))}
        </ul>
      </div>

      <div className="mt-2 flex justify-between gap-2 text-xs text-muted-strong">
        <span>{formatDayLabel(first.date)}</span>
        <span className="hidden sm:inline">{formatDayLabel(middle.date)}</span>
        <span>{formatDayLabel(last.date)}</span>
      </div>
      <p className="mt-1 text-xs text-muted">
        Максимум за день: <span className="font-medium text-muted-strong tabular-nums">{peak}</span>
      </p>
    </Card>
  )
}

/** Admin overview: aggregate counters for users, orders, proposals and chats. */
export function AdminDashboardPage() {
  const access = useAdminAccess()
  const isAdmin = access === 'granted'

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: qk.admin.stats(),
    queryFn: fetchAdminStats,
    staleTime: 60_000,
    enabled: isAdmin,
  })

  if (access === 'loading') {
    return <AdminPageState title="Дашборд" message="Загрузка сессии…" />
  }

  if (access === 'profile-unavailable') {
    return (
      <AdminPageState
        title="Дашборд"
        message="Не удалось загрузить профиль. Проверьте соединение и попробуйте снова."
        retry
      />
    )
  }

  if (access === 'forbidden') {
    return (
      <AdminPageState
        title="Дашборд"
        message="Доступ запрещён: страница доступна только администраторам."
      />
    )
  }

  if (isLoading) {
    return <AdminPageState title="Дашборд" message="Загрузка статистики…" />
  }

  if (error || !data) {
    return (
      <Card className="p-4">
        <div className="flex flex-col gap-3">
          <h1 className="text-xl font-semibold text-forest-900">Дашборд</h1>
          <p className="text-muted-strong">Не удалось загрузить статистику.</p>
          <Button className="self-start" variant="secondary" onClick={() => void refetch()}>
            Повторить
          </Button>
        </div>
      </Card>
    )
  }

  return (
    <section className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold text-forest-900">Дашборд</h1>

      <Card className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-forest-900">Журнал действий</h2>
          <p className="text-sm text-muted-strong">
            История успешных административных изменений и решений по заказам.
          </p>
        </div>
        <Link
          to="/admin/audit"
          className="inline-flex min-h-11 items-center justify-center rounded-xl bg-sage-100 px-4 font-medium text-moss-600 transition-colors hover:bg-sage-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-leaf-500"
        >
          Открыть журнал
        </Link>
      </Card>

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

      <OrderDynamics days={data.orders_daily} />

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
