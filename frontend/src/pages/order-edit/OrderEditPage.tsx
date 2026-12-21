import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { createOrder, fetchOrder, updateOrder, type OrderInput } from '@/api/orders'
import { ApiError } from '@/api/errors'
import { qk } from '@/api/queryKeys'
import { useToast } from '@/app/providers'
import type { Point } from '@/entities/order/lib/distance'
import { useSession } from '@/features/auth/session'
import { fetchMe } from '@/features/auth/profile-api'
import { PickPointMap } from '@/features/pick-point/PickPointMap'
import { PhotoUploader } from '@/features/upload-photos/PhotoUploader'
import { TREE_TYPES } from '@/shared/config/trees'
import { useDocumentTitle } from '@/shared/lib/use-document-title'
import { Button } from '@/shared/ui/Button'
import { Card } from '@/shared/ui/Card'
import { EmptyState } from '@/shared/ui/EmptyState'
import { Field } from '@/shared/ui/Field'
import { Input } from '@/shared/ui/Input'
import { Skeleton } from '@/shared/ui/Skeleton'
import { Textarea } from '@/shared/ui/Textarea'
import { zodResolver } from '@/shared/lib/zodResolver'
import { useForm } from 'react-hook-form'
import {
  EMPTY_FORM,
  createOrderSchema,
  toOrderInput,
  toOrderUpdateInput,
  type OrderFormValues,
} from './schema'
import {
  clearDraft,
  clearEditDraft,
  draftToFormValues,
  loadDraft,
  loadEditDraft,
  saveDraft,
  saveEditDraft,
} from './draft'

/** Converts an ISO timestamp into the value a `datetime-local` input expects. */
function toLocalInput(iso: string): string {
  const date = new Date(iso)
  const pad = (value: number) => String(value).padStart(2, '0')
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  )
}

/** Create and edit share one screen; the route decides which mode is active. */
export function OrderEditPage() {
  const { id } = useParams()
  const isEdit = id !== undefined
  const orderId = isEdit ? Number(id) : null
  useDocumentTitle(`${isEdit ? 'Редактирование заказа' : 'Новый заказ'} — GisOrders`)

  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const toast = useToast()
  const status = useSession((state) => state.status)
  const user = useSession((state) => state.user)
  const setUser = useSession((state) => state.setUser)

  // Create and edit drafts live in separate stores: editing an order must
  // never overwrite or clear the draft of a new order. Edit drafts are keyed
  // by order id so each order restores only its own unsaved changes.
  const [draft] = useState(() =>
    isEdit && orderId !== null ? loadEditDraft(orderId) : loadDraft(),
  )
  const [point, setPoint] = useState<Point | null>(draft?.point ?? null)
  const [pointError, setPointError] = useState<string | null>(null)
  const [photos, setPhotos] = useState<string[]>(draft?.photos ?? [])
  const [uploading, setUploading] = useState(0)

  const [initialValues] = useState<OrderFormValues>(() => draftToFormValues(draft))

  // The server deadline loaded for this order; an unchanged past deadline is
  // allowed in edit mode and omitted from the PATCH payload.
  const originalDeadlineRef = useRef<string | null>(null)
  const [schema] = useState(() =>
    createOrderSchema({ unchangedDeadline: () => originalDeadlineRef.current }),
  )

  const form = useForm<OrderFormValues>({
    resolver: zodResolver(schema),
    defaultValues: initialValues,
    mode: 'onSubmit',
  })
  const { register, handleSubmit, watch, reset, formState: { errors } } = form

  const orderQuery = useQuery({
    queryKey: qk.orders.detail(orderId ?? 0),
    queryFn: () => fetchOrder(orderId as number),
    enabled: isEdit,
  })

  const order = isEdit ? orderQuery.data : undefined
  const isAdmin = user?.is_admin === true
  const isOwner = user !== null && order !== undefined && user.id === order.customer_id
  // Owners may edit only open orders; administrators moderate any status.
  const canEdit =
    isEdit && order !== undefined && (isAdmin || (isOwner && order.status === 'open'))
  const isForeignOrder =
    isEdit && order !== undefined && user !== null && !isOwner && !isAdmin
  const lockedMessage =
    isEdit && order !== undefined && user !== null
      ? isForeignOrder
        ? 'Это заказ другого пользователя — редактировать его может только владелец.'
        : !canEdit
          ? 'Редактирование недоступно: заказ уже в работе или закрыт.'
          : null
      : null
  const locked = lockedMessage !== null

  // A recovered profile (retry button) restores editing rights without reload.
  const retryProfile = useMutation({
    mutationFn: fetchMe,
    onSuccess: (profile) => setUser(profile),
  })

  // Refs keep draft snapshots on the latest point/photos inside the single
  // `watch` subscription without relying on a render closure.
  const pointRef = useRef<Point | null>(point)
  pointRef.current = point
  const photosRef = useRef<string[]>(photos)
  photosRef.current = photos

  // Persist the create-mode draft (debounced inside saveDraft). Writing only
  // when the snapshot changes keeps StrictMode's double mount from creating an
  // empty draft, while point/photo changes still save immediately (P34).
  const draftSnapshot = useRef<string | null>(
    isEdit
      ? null
      : JSON.stringify({
          ...EMPTY_FORM,
          ...draftToFormValues(draft),
          point: draft?.point ?? null,
          photos: draft?.photos ?? [],
        }),
  )

  // Prefill once the order arrives; photos and the point come from the server
  // unless a per-order edit draft adds the user's unsaved changes.
  useEffect(() => {
    if (!order) return
    const serverValues: OrderFormValues = {
      title: order.title,
      description: order.description,
      min_price: order.min_price === null ? '' : String(order.min_price),
      max_price: order.max_price === null ? '' : String(order.max_price),
      deadline: toLocalInput(order.deadline),
      address: order.address,
      tree_type: order.tree_type,
      tree_height: String(order.tree_height),
      tree_diameter: String(order.tree_diameter),
    }
    const restoreDraft = isEdit && canEdit && draft !== null
    const values = restoreDraft ? draftToFormValues(draft) : serverValues
    const nextPoint =
      restoreDraft && draft.point !== null
        ? draft.point
        : { lat: order.lat, lon: order.lon }
    const nextPhotos = restoreDraft ? draft.photos : order.photos ?? []

    originalDeadlineRef.current = serverValues.deadline
    reset(values)
    setPhotos(nextPhotos)
    setPoint(nextPoint)
    photosRef.current = nextPhotos
    pointRef.current = nextPoint
    draftSnapshot.current = JSON.stringify({
      ...EMPTY_FORM,
      ...values,
      point: nextPoint,
      photos: nextPhotos,
    })
  }, [order, reset, isEdit, draft, canEdit])

  useEffect(() => {
    if (isEdit) return
    const persist = () => {
      const snapshot = {
        ...EMPTY_FORM,
        ...form.getValues(),
        point: pointRef.current,
        photos: photosRef.current,
      }
      const serialized = JSON.stringify(snapshot)
      if (serialized === draftSnapshot.current) return
      draftSnapshot.current = serialized
      saveDraft(snapshot)
    }
    persist()
    const subscription = watch(() => persist())
    return () => subscription.unsubscribe()
  }, [watch, isEdit, point, photos, form])

  useEffect(() => {
    if (!isEdit || !canEdit || orderId === null) return
    const persist = () => {
      const snapshot = {
        ...EMPTY_FORM,
        ...form.getValues(),
        point: pointRef.current,
        photos: photosRef.current,
      }
      const serialized = JSON.stringify(snapshot)
      if (serialized === draftSnapshot.current) return
      draftSnapshot.current = serialized
      saveEditDraft(orderId, snapshot)
    }
    persist()
    const subscription = watch(() => persist())
    return () => subscription.unsubscribe()
  }, [watch, isEdit, canEdit, orderId, point, photos, form])

  const save = useMutation({
    mutationFn: (input: Partial<OrderInput>) =>
      isEdit ? updateOrder(orderId as number, input) : createOrder(input as OrderInput),
    onSuccess: async (saved) => {
      if (isEdit && orderId !== null) clearEditDraft(orderId)
      else clearDraft()
      await queryClient.invalidateQueries({ queryKey: qk.orders.all })
      toast.show(isEdit ? 'Изменения сохранены' : 'Заказ опубликован')
      navigate(`/orders/${saved.id}`)
    },
  })

  const submit = handleSubmit((values) => {
    if (locked) return
    if (!point) {
      setPointError('Поставьте точку на карте')
      return
    }
    // Uploads run in parallel; publishing mid-upload would drop them.
    if (uploading > 0) return
    setPointError(null)
    const input = isEdit
      ? toOrderUpdateInput(values, point, originalDeadlineRef.current)
      : toOrderInput(values, point)
    save.mutate({ ...input, photos })
  })

  const serverError =
    save.error instanceof ApiError ? save.error.message : 'Не удалось сохранить заказ'

  if (isEdit && orderQuery.isError) {
    return (
      <section className="mx-auto flex w-full max-w-3xl flex-col gap-4 pb-6">
        <h1 className="text-2xl font-semibold text-forest-900">Редактирование заказа</h1>
        <EmptyState
          title="Не удалось загрузить заказ"
          description="Проверьте соединение и попробуйте ещё раз."
          action={
            <Button onClick={() => void orderQuery.refetch()}>Повторить</Button>
          }
        />
      </section>
    )
  }

  if (isEdit && !order) {
    return (
      <section className="mx-auto flex w-full max-w-3xl flex-col gap-4 pb-6">
        <Skeleton className="h-10 w-2/3" />
        <Skeleton className="h-96 w-full" />
      </section>
    )
  }

  // Without a profile we cannot tell owner from stranger or read the admin
  // flag, so never render an editable form: show loading or a retry state.
  if (isEdit && user === null) {
    if (status === 'loading') {
      return (
        <section className="mx-auto flex w-full max-w-3xl flex-col gap-4 pb-6">
          <Skeleton className="h-10 w-2/3" />
          <Skeleton className="h-96 w-full" />
        </section>
      )
    }

    return (
      <section className="mx-auto flex w-full max-w-3xl flex-col gap-4 pb-6">
        <h1 className="text-2xl font-semibold text-forest-900">Редактирование заказа</h1>
        <EmptyState
          title="Не удалось подтвердить доступ"
          description="Не получилось загрузить профиль. Проверьте соединение и попробуйте ещё раз."
          action={
            status === 'authenticated' ? (
              <Button
                loading={retryProfile.isPending}
                onClick={() => retryProfile.mutate()}
              >
                Повторить
              </Button>
            ) : (
              <Button onClick={() => navigate('/login')}>Войти</Button>
            )
          }
        />
        {retryProfile.isError && (
          <p
            role="alert"
            className="rounded-lg bg-terracotta-50 px-3 py-2 text-sm text-terracotta-600"
          >
            {retryProfile.error instanceof ApiError
              ? retryProfile.error.message
              : 'Не удалось загрузить профиль'}
          </p>
        )}
      </section>
    )
  }

  return (
    <section className="mx-auto flex w-full max-w-3xl flex-col gap-4 pb-6">
      <h1 className="text-2xl font-semibold text-forest-900">
        {isEdit ? 'Редактирование заказа' : 'Новый заказ'}
      </h1>

      {!isEdit && (
        <p className="text-sm text-muted-strong">Черновик сохраняется автоматически</p>
      )}

      {lockedMessage && (
        <Card className="p-4">
          <p role="status" className="text-sm text-muted-strong">
            {lockedMessage}
          </p>
        </Card>
      )}

      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        <Field label="Название" htmlFor="order-title" error={errors.title?.message}>
          <Input
            id="order-title"
            type="text"
            maxLength={200}
            disabled={locked}
            {...register('title')}
          />
        </Field>

        <Field
          label="Описание"
          htmlFor="order-description"
          hint="Что нужно сделать, какие работы входят"
          error={errors.description?.message}
        >
          <Textarea id="order-description" rows={4} disabled={locked} {...register('description')} />
        </Field>

        <h2 className="mt-2 border-t border-line pt-4 text-base font-semibold text-forest-900">
          Бюджет и срок
        </h2>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Цена от" htmlFor="order-min-price" error={errors.min_price?.message}>
            <Input
              id="order-min-price"
              type="number"
              inputMode="numeric"
              min="0"
              step="1"
              disabled={locked}
              {...register('min_price')}
            />
          </Field>

          <Field label="Цена до" htmlFor="order-max-price" error={errors.max_price?.message}>
            <Input
              id="order-max-price"
              type="number"
              inputMode="numeric"
              min="0"
              step="1"
              disabled={locked}
              {...register('max_price')}
            />
          </Field>
        </div>

        <Field
          label="Срок"
          htmlFor="order-deadline"
          error={errors.deadline?.message}
        >
          <Input id="order-deadline" type="datetime-local" disabled={locked} {...register('deadline')} />
        </Field>

        <h2 className="mt-2 border-t border-line pt-4 text-base font-semibold text-forest-900">
          Где и что за дерево
        </h2>

        <Field
          label="Адрес"
          htmlFor="order-address"
          error={errors.address?.message}
        >
          <Input
            id="order-address"
            type="text"
            maxLength={500}
            disabled={locked}
            {...register('address')}
          />
        </Field>

        <Field
          label="Порода"
          htmlFor="order-tree-type"
          hint="Можно выбрать из списка или ввести свою"
          error={errors.tree_type?.message}
        >
          <Input id="order-tree-type" type="text" list="tree-types" maxLength={50} disabled={locked} {...register('tree_type')} />
          <datalist id="tree-types">
            {TREE_TYPES.map((type) => (
              <option key={type} value={type} />
            ))}
          </datalist>
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Высота, м" htmlFor="order-tree-height" error={errors.tree_height?.message}>
            <Input
              id="order-tree-height"
              type="number"
              inputMode="decimal"
              min="1"
              step="0.5"
              disabled={locked}
              {...register('tree_height')}
            />
          </Field>

          <Field label="Диаметр, см" htmlFor="order-tree-diameter" error={errors.tree_diameter?.message}>
            <Input
              id="order-tree-diameter"
              type="number"
              inputMode="numeric"
              min="1"
              step="1"
              disabled={locked}
              {...register('tree_diameter')}
            />
          </Field>
        </div>

        <h2 className="mt-2 border-t border-line pt-4 text-base font-semibold text-forest-900">
          Фото и точка на карте
        </h2>

        <Field label="Фотографии" htmlFor="order-photos">
          <PhotoUploader
            photos={photos}
            onChange={setPhotos}
            onUploadingChange={setUploading}
            disabled={locked}
          />
        </Field>

        <fieldset className="flex flex-col gap-1.5">
          <legend className="text-sm font-medium text-forest-900">Точка на карте</legend>
          <PickPointMap
            point={point}
            onPick={(next) => {
              setPoint(next)
              setPointError(null)
            }}
            disabled={locked}
          />
          <p className="text-sm text-muted-strong">
            Клик по карте ставит точку заказа — адрес увидит исполнитель
          </p>
          {pointError && (
            <p role="alert" className="text-sm text-terracotta-600">
              {pointError}
            </p>
          )}
        </fieldset>

        {save.isError && (
          <p
            role="alert"
            className="rounded-lg bg-terracotta-50 px-3 py-2 text-sm text-terracotta-600"
          >
            {serverError}
          </p>
        )}

        {uploading > 0 && (
          <p role="status" className="text-sm text-muted-strong">
            Дождитесь загрузки фото
          </p>
        )}

        <Button
          type="submit"
          loading={save.isPending}
          disabled={locked || uploading > 0}
          className="self-start"
        >
          {isEdit ? 'Сохранить' : 'Опубликовать'}
        </Button>
      </form>
    </section>
  )
}
