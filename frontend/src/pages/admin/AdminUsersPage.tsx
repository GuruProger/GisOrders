import { useCallback, useEffect, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'

import { Button } from '@/shared/ui/Button'
import { Card } from '@/shared/ui/Card'
import { ConfirmDialog } from '@/shared/ui/ConfirmDialog'
import { EmptyState } from '@/shared/ui/EmptyState'
import { Field } from '@/shared/ui/Field'
import { Input } from '@/shared/ui/Input'
import Table, { TableHeader, TableRow, TableCell } from '@/shared/ui/Table'

import {
  fetchUsers,
  type UserListFilters,
  blockUser,
  deleteUser,
  unblockUser,
  updateUser,
} from '@/api/users'
import { qk } from '@/api/queryKeys'
import { useSession } from '@/features/auth/session'
import { useToast } from '@/app/providers'
import { AdminListError, AdminPageHeading, AdminPageState, useAdminAccess } from './admin-access'

const PAGE_SIZE = 20
const PAGE_TITLE = 'Пользователи админ-панели'

export function AdminUsersPage() {
  const access = useAdminAccess()
  const currentUserId = useSession((state) => state.user?.id ?? null)
  const toast = useToast()

  const [filters, setFilters] = useState<UserListFilters>({ page: 1, per_page: PAGE_SIZE })
  const [pendingId, setPendingId] = useState<number | null>(null)
  const [confirm, setConfirm] = useState<{
    id: number | null
    action: 'block' | 'unblock' | 'delete' | 'setAdmin'
    title: string
    description: string
  } | null>(null)

  const isAdmin = access === 'granted'

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: qk.users.list(filters),
    queryFn: () => fetchUsers(filters),
    staleTime: 60_000,
    enabled: isAdmin,
    // Keep the filters and rows mounted while a new page/filter is fetched;
    // otherwise the search input unmounts on every keystroke.
    placeholderData: keepPreviousData,
  })

  // The toast host must not be called during render. Report a failed list
  // request once per error object instead.
  useEffect(() => {
    if (error) toast.show('Ошибка загрузки пользователей')
  }, [error, toast])

  const handleBlock = useCallback(async (id: number, currentlyActive: boolean) => {
    setPendingId(id)
    try {
      if (currentlyActive) {
        await blockUser(id)
      } else {
        await unblockUser(id)
      }
      // Refresh before the toast so the row already shows the new status when
      // the success message appears.
      await refetch()
      toast.show(
        currentlyActive ? 'Пользователь заблокирован' : 'Пользователь разблокирован',
      )
    } catch {
      toast.show('Не удалось изменить статус пользователя')
    } finally {
      setPendingId(null)
    }
  }, [refetch, toast])

  const handleSetAdmin = useCallback(async (id: number, currentlyAdmin: boolean) => {
    setPendingId(id)
    try {
      await updateUser(id, { is_admin: !currentlyAdmin })
      await refetch()
      toast.show(`Пользователю ${!currentlyAdmin ? 'выданы' : 'сняты'} права администратора`)
    } catch {
      toast.show('Не удалось изменить права пользователя')
    } finally {
      setPendingId(null)
    }
  }, [refetch, toast])

  const handleDelete = useCallback(async (id: number) => {
    setPendingId(id)
    try {
      await deleteUser(id)
      await refetch()
      toast.show('Пользователь удалён')
    } catch {
      toast.show('Не удалось удалить пользователя')
    } finally {
      setPendingId(null)
    }
  }, [refetch, toast])

  if (access === 'loading') {
    return <AdminPageState title={PAGE_TITLE} message="Загрузка сессии…" />
  }

  if (access === 'profile-unavailable') {
    return (
      <AdminPageState
        title={PAGE_TITLE}
        message="Не удалось загрузить профиль. Проверьте соединение и попробуйте снова."
        retry
      />
    )
  }

  if (access === 'forbidden') {
    return (
      <AdminPageState
        title={PAGE_TITLE}
        message="Доступ запрещён: страница доступна только администраторам."
      />
    )
  }

  if (isLoading) {
    return <AdminPageState title={PAGE_TITLE} message="Загрузка пользователей…" />
  }

  if (error) {
    return (
      <AdminListError
        title={PAGE_TITLE}
        message="Не удалось загрузить пользователей."
        onRetry={() => void refetch()}
      />
    )
  }

  const users = data?.users ?? []
  const total = data?.total ?? 0

  return (
    <Card>
      <div className="flex flex-col gap-4">
        <AdminPageHeading>{PAGE_TITLE}</AdminPageHeading>

        <div className="flex flex-col sm:flex-row sm:items-end gap-3">
          <Field label="Поиск" htmlFor="user-search">
            <Input
              id="user-search"
              placeholder="Имя или email"
              value={filters.search ?? ''}
              onChange={(e) => {
                setFilters({ ...filters, page: 1, search: e.target.value })
              }}
            />
          </Field>

          <Field label="Активные" htmlFor="user-active">
            <select
              id="user-active"
              value={String(filters.is_active ?? '')}
              onChange={(e) => {
                const val = e.target.value
                setFilters({ ...filters, page: 1, is_active: val === '' ? undefined : val === 'true' })
              }}
              className="min-h-11 w-full rounded-xl border border-line bg-card px-3 text-base text-forest-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-leaf-500"
            >
              <option value="">Все</option>
              <option value="true">Да</option>
              <option value="false">Нет</option>
            </select>
          </Field>

          <Field label="Администраторы" htmlFor="user-admin">
            <select
              id="user-admin"
              value={String(filters.is_admin ?? '')}
              onChange={(e) => {
                const val = e.target.value
                setFilters({ ...filters, page: 1, is_admin: val === '' ? undefined : val === 'true' })
              }}
              className="min-h-11 w-full rounded-xl border border-line bg-card px-3 text-base text-forest-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-leaf-500"
            >
              <option value="">Все</option>
              <option value="true">Да</option>
              <option value="false">Нет</option>
            </select>
          </Field>
        </div>

        {users.length === 0 ? (
          <EmptyState
            title="Пользователей нет"
            description="По заданным фильтрам пользователи не найдены."
          />
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableCell>ID</TableCell>
                  <TableCell>Имя пользователя</TableCell>
                  <TableCell>Email</TableCell>
                  <TableCell>Телефон</TableCell>
                  <TableCell>Роль</TableCell>
                  <TableCell>Статус</TableCell>
                  <TableCell className="text-right">Действия</TableCell>
                </TableRow>
              </TableHeader>
              {users.map((u) => (
                <TableRow key={u.id}>
                  <TableCell>{u.id}</TableCell>
                  <TableCell>{u.username}</TableCell>
                  <TableCell>{u.email}</TableCell>
                  <TableCell>{u.phone_number ?? '—'}</TableCell>
                  <TableCell>
                    {u.is_admin ? (
                      <span className="text-moss-600 font-medium">Админ</span>
                    ) : (
                      <span className="text-muted-strong">Пользователь</span>
                    )}
                  </TableCell>
                  <TableCell>
                    {u.is_active ? (
                      <span className="text-moss-600">Активен</span>
                    ) : (
                      <span className="text-terracotta-600">Заблокирован</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      loading={pendingId === u.id}
                      disabled={u.id === currentUserId}
                      onClick={() => handleBlock(u.id, u.is_active)}
                    >
                      {u.is_active ? 'Заблокировать' : 'Разблокировать'}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      loading={pendingId === u.id}
                      disabled={u.id === currentUserId}
                      onClick={() => handleSetAdmin(u.id, u.is_admin)}
                    >
                      {u.is_admin ? 'Снять права админа' : 'Выдать права админа'}
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      loading={pendingId === u.id}
                      disabled={u.id === currentUserId}
                      onClick={() => {
                        setConfirm({
                          id: u.id,
                          action: 'delete',
                          title: 'Удалить пользователя',
                          description: `Вы уверены, что хотите удалить пользователя «${u.username}»? Это действие необратимо.`,
                        })
                      }}
                    >
                      Удалить
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </Table>

            <div className="flex items-center justify-between mt-4 text-sm text-muted-strong">
              <span>Показано {users.length} из {total}</span>
              <div className="flex gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={(filters.page ?? 1) <= 1 || pendingId !== null}
                  onClick={() =>
                    setFilters({ ...filters, page: (filters.page ?? 1) - 1 })
                  }
                >
                  Назад
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={(filters.page ?? 1) * (filters.per_page ?? PAGE_SIZE) >= total || pendingId !== null}
                  onClick={() =>
                    setFilters({ ...filters, page: (filters.page ?? 1) + 1 })
                  }
                >
                  Вперёд
                </Button>
              </div>
            </div>
          </>
        )}
      </div>

      {confirm && (
        <ConfirmDialog
          open
          title={confirm.title}
          description={confirm.description}
          confirmLabel={confirm.action === 'delete' ? 'Удалить' : 'Подтвердить'}
          cancelLabel="Отмена"
          tone={confirm.action === 'delete' ? 'danger' : 'primary'}
          pending={pendingId === confirm.id}
          onConfirm={() => {
            if (confirm.action === 'delete') {
              handleDelete(confirm.id!)
            }
            setConfirm(null)
          }}
          onCancel={() => setConfirm(null)}
        />
      )}
    </Card>
  )
}
