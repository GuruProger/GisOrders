import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { ApiError } from '@/api/errors'
import { closeOrder, confirmOrder, deleteOrder, fetchOrder } from '@/api/orders'
import { fetchMyProposals, fetchOrderProposals, withdrawProposal } from '@/api/proposals'
import { qk } from '@/api/queryKeys'
import type { Order } from '@/api/types'
import { ProposalList } from '@/features/accept-proposal/ProposalList'
import { CHATS_FALLBACK_PATH, useOrderChatPath } from '@/features/chat/resolve-chat'
import { ProposalForm } from '@/features/create-proposal/ProposalForm'
import { useProposalCreatedToast } from '@/features/create-proposal/useProposalCreatedToast'
import { useToast } from '@/app/providers'
import { useSession } from '@/features/auth/session'
import { useRoleMode } from '@/features/switch-role/model'
import { formatDeadline, formatMoney, formatShortDate } from '@/shared/lib/format'
import { plural } from '@/shared/lib/plural'
import { useDocumentTitle } from '@/shared/lib/use-document-title'
import { Badge } from '@/shared/ui/Badge'
import { Button } from '@/shared/ui/Button'
import { Card } from '@/shared/ui/Card'
import { ConfirmDialog } from '@/shared/ui/ConfirmDialog'
import { EmptyState } from '@/shared/ui/EmptyState'
import { Skeleton } from '@/shared/ui/Skeleton'
import { Textarea } from '@/shared/ui/Textarea'
import { MapView } from '@/widgets/map/MapView'
import { buildMarkers } from '@/widgets/map/markers'
import { PhotoGallery } from './PhotoGallery'

type DialogKind = 'close' | 'delete' | 'withdraw' | null

const PROPOSAL_FORMS: [string, string, string] = ['отклик', 'отклика', 'откликов']

function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404
}

function errorMessage(error: unknown): string | null {
  if (!error) return null
  return error instanceof Error ? error.message : 'Не удалось выполнить действие'
}

/** `2 000 ₽ — 3 500 ₽`, a single bound, or «Не указана». */
function formatPriceRange(order: Order): string {
  const { min_price: min, max_price: max } = order
  if (min === null && max === null) return 'Не указана'
  if (min !== null && max !== null) {
    return min === max ? formatMoney(min) : `${formatMoney(min)} — ${formatMoney(max)}`
  }
  return min !== null ? formatMoney(min) : formatMoney(max as number)
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs font-medium tracking-wide text-muted uppercase">{label}</dt>
      <dd className="text-base text-forest-900 tabular-nums">{value}</dd>
    </div>
  )
}

/** Link to the order conversation; falls back to the chats list until resolved. */
function ChatLink({ to }: { to: string }) {
  return (
    <Link
      to={to}
      className="inline-flex min-h-11 items-center text-sm font-medium text-moss-600 underline decoration-moss-600/40 underline-offset-2 hover:decoration-moss-600 focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-leaf-500 focus-visible:outline-none"
    >
      Перейти в чат
    </Link>
  )
}

/** Order details with status-aware actions for the owner and executors. */
export function OrderPage() {
  const { id: rawId } = useParams()
  const id = Number(rawId)
  const validId = Number.isInteger(id) && id > 0
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const toast = useToast()
  const notifyProposalCreated = useProposalCreatedToast()
  const user = useSession((state) => state.user)
  const [mode, setMode] = useRoleMode()
  const [dialog, setDialog] = useState<DialogKind>(null)
  const [closeReason, setCloseReason] = useState('')

  const query = useQuery({
    queryKey: qk.orders.detail(id),
    queryFn: () => fetchOrder(id),
    enabled: validId,
  })

  const order = query.data ?? null
  const markers = useMemo(() => (order ? buildMarkers([order]) : []), [order])

  useDocumentTitle(order ? `${order.title} — GisOrders` : 'Заказ — GisOrders')

  // Ownership is computed before the early returns so hooks below keep their order.
  const isOwner = user !== null && order !== null && user.id === order.customer_id
  // Administrators may manage (and edit) any order, just like its owner.
  const canManage = isOwner || user?.is_admin === true
  // Until the profile is restored after a transient session error (`user ===
  // null`), do not guess the visitor's role and do not expose owner/executor
  // actions that may be wrong.
  const canRespond = user !== null && !canManage && order?.status === 'open'

  const close = useMutation({
    mutationFn: () => closeOrder(id, closeReason.trim() || undefined),
    onSuccess: () => {
      setDialog(null)
      setCloseReason('')
      void queryClient.invalidateQueries({ queryKey: qk.orders.all })
      toast.show('Заказ закрыт')
    },
  })

  const confirm = useMutation({
    mutationFn: () => confirmOrder(id),
    onSuccess: () => {
      setDialog(null)
      void queryClient.invalidateQueries({ queryKey: qk.orders.all })
      toast.show('Завершение работы подтверждено')
    },
  })

  const remove = useMutation({
    mutationFn: () => deleteOrder(id),
    onSuccess: () => {
      setDialog(null)
      // The list refreshes on the next screen; the detail query may answer 404
      // once before this page unmounts, which is expected for a deleted order.
      void queryClient.invalidateQueries({ queryKey: qk.orders.all })
      toast.show('Заказ удалён')
      navigate('/my/orders', { replace: true })
    },
  })

  // Only a non-owner, non-admin executor needs the proposals list; owners,
  // administrators and customer-mode visitors never fetch it (ruling P28).
  // Assigned and completed orders need it too: the executor must see whether
  // their own proposal was accepted, whether completion is confirmed and
  // where the chat is.
  const needsMyProposal =
    user !== null &&
    !canManage &&
    (order?.status === 'open' ||
      order?.status === 'assigned' ||
      order?.status === 'completed')
  const mineQuery = useQuery({
    queryKey: qk.proposals.mine(),
    queryFn: fetchMyProposals,
    enabled: needsMyProposal && mode === 'executor',
  })

  // The owner sees every proposal of the order (accept action included).
  const proposalsQuery = useQuery({
    queryKey: qk.proposals.forOrder(id),
    queryFn: () => fetchOrderProposals(id),
    enabled: validId && isOwner,
  })

  const myProposal = useMemo(
    () =>
      mineQuery.data?.find((proposal) => proposal.order_id === id) ?? null,
    [mineQuery.data, id],
  )

  // Resolve the concrete `/chats/:id` only when the chat link is on screen.
  const showsChatLink =
    order !== null &&
    (order.status === 'assigned' || order.status === 'completed') &&
    (isOwner || myProposal?.status === 'accepted')
  const chatPath = useOrderChatPath(id, validId && showsChatLink)

  const withdraw = useMutation({
    mutationFn: (proposalId: number) => withdrawProposal(proposalId),
    onSuccess: async () => {
      setDialog(null)
      void queryClient.invalidateQueries({ queryKey: qk.proposals.mine() })
      void queryClient.invalidateQueries({ queryKey: qk.orders.detail(id) })
      void queryClient.invalidateQueries({ queryKey: qk.orders.all })
      toast.show('Отклик отозван')
    },
  })

  if (!validId || isNotFound(query.error)) {
    return (
      <EmptyState
        title="Заказ не найден"
        description="Возможно, ссылка устарела или заказ удалён."
        action={<Button onClick={() => navigate('/')}>К ленте</Button>}
      />
    )
  }

  if (query.isLoading) {
    return (
      <section className="mx-auto flex w-full max-w-3xl flex-col gap-3">
        <Skeleton className="h-52 w-full" />
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-40 w-full" />
      </section>
    )
  }

  if (query.isError || !order) {
    return (
      <EmptyState
        title="Не удалось загрузить заказ"
        description="Проверьте соединение и попробуйте ещё раз."
        action={<Button onClick={() => void query.refetch()}>Повторить</Button>}
      />
    )
  }

  const priceMissing = order.min_price === null && order.max_price === null

  return (
    <section className="mx-auto flex w-full max-w-3xl flex-col gap-4 pb-6">
      <Link
        to="/"
        className="inline-flex min-h-11 items-center text-sm font-medium text-moss-600 hover:underline focus-visible:ring-2 focus-visible:ring-leaf-500 focus-visible:outline-none"
      >
        ← К ленте
      </Link>

      <PhotoGallery photos={order.photos} title={order.title} />

      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-2xl font-semibold text-forest-900">{order.title}</h1>
        <Badge status={order.status} />
      </div>

      <p className="text-sm text-muted-strong">Опубликован {formatShortDate(order.created_at)}</p>

      <p className="text-base whitespace-pre-line text-forest-900">{order.description}</p>

      <Card className="p-4">
        <dl className="grid gap-4 sm:grid-cols-2">
          <InfoRow label="Адрес" value={order.address} />
          <InfoRow label="Срок" value={formatDeadline(order.deadline)} />
          <InfoRow label="Цена" value={formatPriceRange(order)} />
          <InfoRow
            label="Порода и размеры"
            value={`${order.tree_type} · ${order.tree_height} м · ⌀ ${order.tree_diameter} см`}
          />
          {order.status === 'closed' && order.closed_at && (
            <InfoRow label="Закрыт" value={formatShortDate(order.closed_at)} />
          )}
          {order.cancellation_reason && (
            <InfoRow label="Причина отмены" value={order.cancellation_reason} />
          )}
        </dl>
      </Card>

      <div className="overflow-hidden rounded-xl border border-line bg-card">
        <MapView
          markers={markers}
          center={{ lat: order.lat, lon: order.lon }}
          className="h-56"
        />
      </div>

      {order.status === 'assigned' && (
        <Card className="flex flex-col gap-2 p-4">
          <p className="font-semibold text-forest-900">Исполнитель выбран</p>
          <p className="text-sm text-muted-strong">
            Заказ передан исполнителю, обсуждение продолжается в чате.
          </p>
          {order.executor_confirmed_at && (
            <p className="text-sm text-muted-strong">
              Исполнитель подтвердил завершение работы
              <span> · {formatShortDate(order.executor_confirmed_at)}</span>
            </p>
          )}
          {(isOwner || myProposal?.status === 'accepted') && (
            <ChatLink to={chatPath ?? CHATS_FALLBACK_PATH} />
          )}
        </Card>
      )}

      {order.status === 'completed' && (
        <Card className="flex flex-col gap-2 p-4">
          <div className="flex items-center justify-between gap-3">
            <p className="font-semibold text-forest-900">Работа завершена</p>
            <Badge status={order.status} />
          </div>
          <p className="text-sm text-muted-strong">
            Исполнитель подтвердил завершение работы
            {order.executor_confirmed_at && (
              <span> · {formatShortDate(order.executor_confirmed_at)}</span>
            )}
          </p>
          {isOwner && (
            <p className="text-sm text-muted-strong">
              Проверьте результат и закройте заказ, чтобы завершить его в сервисе.
            </p>
          )}
          {(isOwner || myProposal?.status === 'accepted') && (
            <ChatLink to={chatPath ?? CHATS_FALLBACK_PATH} />
          )}
        </Card>
      )}

      {(order.status === 'assigned' || order.status === 'completed') &&
        !isOwner &&
        mode === 'executor' &&
        myProposal && (
          <Card className="flex flex-col gap-2 p-4">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-lg font-semibold text-forest-900">Ваш отклик</h2>
              <Badge status={myProposal.status} />
            </div>
            <p className="text-sm text-muted-strong">
              Ваша цена:{' '}
              <span className="text-base font-semibold text-forest-900 tabular-nums">
                {formatMoney(myProposal.proposed_price)}
              </span>
            </p>
            {myProposal.status === 'rejected' && (
              <p className="text-sm text-muted-strong">
                Заказчик выбрал другого исполнителя. Найдите новый заказ в ленте.
              </p>
            )}
            {myProposal.status === 'accepted' &&
              order.status === 'assigned' &&
              !order.executor_confirmed_at && (
                <div className="flex flex-col gap-2">
                  <Button
                    onClick={() => confirm.mutate()}
                    disabled={confirm.isPending}
                    variant="secondary"
                    className="self-start"
                  >
                    Завершить работу
                  </Button>
                  {confirm.isError && (
                    <p role="alert" className="text-sm text-terracotta-600">
                      {errorMessage(confirm.error)}
                    </p>
                  )}
                </div>
              )}
            {myProposal.status === 'accepted' && order.status === 'completed' && (
              <p className="text-sm text-muted-strong">
                Вы подтвердили завершение работы
                {order.executor_confirmed_at && (
                  <span> · {formatShortDate(order.executor_confirmed_at)}</span>
                )}
                . Заказ ждёт закрытия заказчиком.
              </p>
            )}
          </Card>
        )}

      {isOwner && (
        <section className="flex flex-col gap-3" aria-labelledby="order-proposals-title">
          <div className="flex items-center justify-between gap-3">
            <h2 id="order-proposals-title" className="text-lg font-semibold text-forest-900">
              Отклики
            </h2>
            {proposalsQuery.data && (
              <span className="text-sm text-muted-strong">
                {proposalsQuery.data.length}{' '}
                {plural(proposalsQuery.data.length, PROPOSAL_FORMS)}
              </span>
            )}
          </div>

          {proposalsQuery.isLoading && (
            <>
              <Skeleton className="h-28 w-full" />
              <Skeleton className="h-28 w-full" />
            </>
          )}

          {proposalsQuery.isError && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-line bg-card p-3">
              <span className="text-sm text-muted-strong">
                Не удалось загрузить отклики.
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void proposalsQuery.refetch()}
              >
                Повторить
              </Button>
            </div>
          )}

          {proposalsQuery.data && proposalsQuery.data.length === 0 && (
            <p className="rounded-xl border border-line bg-card p-4 text-sm text-muted-strong">
              Пока нет откликов. Заказ увидят исполнители в ленте рядом с вами.
            </p>
          )}

          {proposalsQuery.data && proposalsQuery.data.length > 0 && (
            <ProposalList
              order={order}
              proposals={proposalsQuery.data}
              onAccepted={() => toast.show('Исполнитель выбран')}
            />
          )}
        </section>
      )}

      {canManage &&
        (order.status === 'open' ||
          order.status === 'completed' ||
          (order.status === 'assigned' && user?.is_admin === true)) && (
          <div className="flex flex-wrap gap-2">
            {order.status === 'open' && (
              <Button
                variant="secondary"
                onClick={() => navigate(`/orders/${order.id}/edit`)}
              >
                Редактировать
              </Button>
            )}
            {(order.status === 'open' ||
              (order.status === 'completed' &&
                (order.executor_confirmed_at !== null || user?.is_admin === true)) ||
              (order.status === 'assigned' && user?.is_admin === true)) && (
              <Button
                onClick={() => {
                  close.reset()
                  setCloseReason('')
                  setDialog('close')
                }}
              >
                Закрыть заказ
              </Button>
            )}
            <Button variant="danger" onClick={() => setDialog('delete')}>
              Удалить
            </Button>
          </div>
        )}

      {canRespond && (
        <Card className="flex flex-col gap-3 p-4">
          {mode !== 'executor' ? (
            <>
              <p className="text-sm text-muted-strong">
                Вы в режиме заказчика. Чтобы откликнуться на чужой заказ, переключитесь в режим
                исполнителя.
              </p>
              <Button variant="secondary" onClick={() => setMode('executor')}>
                Перейти в режим исполнителя
              </Button>
            </>
          ) : mineQuery.isError ? (
            <div className="flex flex-col gap-2">
              <p className="text-sm text-muted-strong">
                Не удалось проверить ваш отклик на этот заказ.
              </p>
              <Button
                variant="secondary"
                className="self-start"
                onClick={() => void mineQuery.refetch()}
              >
                Повторить
              </Button>
            </div>
          ) : mineQuery.isLoading ? (
            // Avoid flashing the form while the proposals list is still loading.
            <Skeleton className="h-24 w-full" data-testid="proposal-skeleton" />
          ) : myProposal ? (
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-lg font-semibold text-forest-900">Ваш отклик</h2>
                <Badge status={myProposal.status} />
              </div>

              <p className="text-sm text-muted-strong">
                Оставлен {formatShortDate(myProposal.created_at)}
              </p>

              <p className="text-sm text-muted-strong">
                Ваша цена:{' '}
                <span className="text-base font-semibold text-forest-900 tabular-nums">
                  {formatMoney(myProposal.proposed_price)}
                </span>
              </p>

              {myProposal.message && (
                <p className="text-base whitespace-pre-line text-forest-900">
                  {myProposal.message}
                </p>
              )}

              {myProposal.status === 'pending' && (
                <Button
                  variant="secondary"
                  className="self-start"
                  onClick={() => setDialog('withdraw')}
                >
                  Отозвать
                </Button>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <h2 className="text-lg font-semibold text-forest-900">Откликнуться</h2>
              <ProposalForm
                orderId={order.id}
                maxPrice={order.max_price}
                onCreated={() => notifyProposalCreated(order.id)}
              />
            </div>
          )}
        </Card>
      )}

      {priceMissing && isOwner && order.status === 'open' && (
        <p className="text-sm text-muted-strong">
          Укажите цену при редактировании, чтобы исполнителям было проще выбрать заказ.
        </p>
      )}

      {user === null && (
        <p
          role="status"
          className="rounded-xl border border-line bg-card p-4 text-sm text-muted-strong"
        >
          Загружаем профиль…
        </p>
      )}

      <ConfirmDialog
        open={dialog === 'close'}
        title="Закрыть заказ?"
        description={
          <div className="flex flex-col gap-2">
            <p>Заказ «{order.title}» будет закрыт.</p>
            <p>Все чаты этого заказа закроются, а отклики без решения будут отклонены.</p>
          </div>
        }
        confirmLabel="Закрыть заказ"
        pending={close.isPending}
        error={errorMessage(close.error)}
        onConfirm={() => close.mutate()}
        onCancel={() => {
          if (close.isPending) return
          setDialog(null)
          setCloseReason('')
          close.reset()
        }}
      >
        <label className="flex flex-col gap-1 text-sm font-medium text-forest-900">
          Причина отмены (необязательно)
          <Textarea
            value={closeReason}
            onChange={(event) => setCloseReason(event.target.value)}
            maxLength={500}
            rows={2}
            placeholder="Например, передумал или нашёл другого исполнителя"
          />
        </label>
      </ConfirmDialog>

      <ConfirmDialog
        open={dialog === 'delete'}
        title="Удалить заказ?"
        description="Заказ будет удалён без возможности восстановления."
        confirmLabel="Удалить"
        tone="danger"
        pending={remove.isPending}
        error={errorMessage(remove.error)}
        onConfirm={() => remove.mutate()}
        onCancel={() => {
          if (remove.isPending) return
          setDialog(null)
          remove.reset()
        }}
      />
      <ConfirmDialog
        open={dialog === 'withdraw'}
        title="Отозвать отклик?"
        description={`Отклик на «${order.title}» будет отозван. Продолжить?`}
        confirmLabel="Отозвать"
        pending={withdraw.isPending}
        error={errorMessage(withdraw.error)}
        onConfirm={() => {
          if (myProposal) withdraw.mutate(myProposal.id)
        }}
        onCancel={() => {
          if (withdraw.isPending) return
          setDialog(null)
          withdraw.reset()
        }}
      />
    </section>
  )
}
