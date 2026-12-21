import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router'
import type { Order, User } from '@/api/types'
import { useSession } from '@/features/auth/session'
import { STORAGE_KEYS } from '@/shared/lib/storage'
import { mapApi, resetMapApi } from '@/test/mapMocks'
import { server } from '@/test/msw'
import { TestProviders } from '@/test/providers'
import { clearAllDrafts } from './draft'
import { OrderEditPage } from './OrderEditPage'

vi.mock('react-leaflet', () => import('@/test/mapMocks'))
vi.mock('@/widgets/map/MarkerClusterGroup', () => import('@/test/mapMocks'))

// A pending debounced write would otherwise land in the next test's storage.
afterEach(() => {
  clearAllDrafts()
})

const user: User = {
  id: 2,
  email: 'customer@example.com',
  username: 'customer',
  phone_number: null,
  is_admin: false,
  is_active: true,
}

const order: Order = {
  id: 1,
  title: 'Спилить сухое дерево',
  description: 'Дерево во дворе, нужен аккуратный спил.',
  min_price: 2000,
  max_price: 3500,
  deadline: '2027-12-01T10:00:00Z',
  address: 'Москва, ул. Лесная, 1',
  tree_type: 'сосна',
  tree_height: 12,
  tree_diameter: 35,
  photos: null,
  status: 'open',
  created_at: '2026-10-01T10:00:00Z',
  closed_at: null,
  executor_confirmed_at: null,
  cancellation_reason: null,
  customer_id: user.id,
  accepted_proposal_id: null,
  lat: 55.751,
  lon: 37.618,
  proposals_count: 0,
}

const FUTURE_DEADLINE = '2099-12-01T10:00'

function renderCreate() {
  return render(
    <TestProviders initialEntries={['/orders/new']}>
      <Routes>
        <Route path="/orders/new" element={<OrderEditPage />} />
        <Route path="/orders/:id/edit" element={<OrderEditPage />} />
        <Route path="/orders/:id" element={<p>Карточка заказа</p>} />
      </Routes>
    </TestProviders>,
  )
}

function renderEdit(id: number) {
  return render(
    <TestProviders initialEntries={[`/orders/${id}/edit`]}>
      <Routes>
        <Route path="/orders/new" element={<OrderEditPage />} />
        <Route path="/orders/:id/edit" element={<OrderEditPage />} />
        <Route path="/orders/:id" element={<p>Карточка заказа</p>} />
      </Routes>
    </TestProviders>,
  )
}

async function fillBaseForm(values: {
  title?: string
  description?: string
  address?: string
  deadline?: string
} = {}) {
  await userEvent.type(
    screen.getByLabelText('Название'),
    values.title ?? 'Спилить сухое дерево',
  )
  await userEvent.type(
    screen.getByLabelText('Описание'),
    values.description ?? 'Дерево во дворе, нужен аккуратный спил.',
  )
  await userEvent.type(
    screen.getByLabelText('Адрес'),
    values.address ?? 'Москва, ул. Лесная, 1',
  )
  await userEvent.type(screen.getByLabelText('Порода'), 'сосна')
  await userEvent.type(screen.getByLabelText('Высота, м'), '12')
  await userEvent.type(screen.getByLabelText('Диаметр, см'), '35')
  fireEvent.change(screen.getByLabelText('Срок'), {
    target: { value: values.deadline ?? FUTURE_DEADLINE },
  })
}

async function pickPoint(lat = 55.75, lon = 37.61) {
  await act(async () => {
    mapApi.click?.({ latlng: { lat, lng: lon } })
  })
}

function imageFile(name: string): File {
  return new File(['image-bytes'], name, { type: 'image/png' })
}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))

beforeEach(() => {
  localStorage.clear()
  resetMapApi()
  useSession.setState({ user, status: 'authenticated' })
})

afterEach(() => {
  server.resetHandlers()
  useSession.getState().clear()
  localStorage.clear()
  vi.unstubAllGlobals()
})

afterAll(() => server.close())

test('rejects title shorter than five characters', async () => {
  let posted = 0
  server.use(
    http.post('/api/v1/orders/', () => {
      posted += 1
      return HttpResponse.json(order)
    }),
  )

  renderCreate()
  await fillBaseForm({ title: 'Саша' })
  await pickPoint()

  await userEvent.click(screen.getByRole('button', { name: 'Опубликовать' }))

  expect(
    await screen.findByText('Название должно быть не короче 5 символов'),
  ).toBeInTheDocument()
  expect(posted).toBe(0)
})

test('rejects deadline in the past', async () => {
  let posted = 0
  server.use(
    http.post('/api/v1/orders/', () => {
      posted += 1
      return HttpResponse.json(order)
    }),
  )

  renderCreate()
  await fillBaseForm({ deadline: '2020-01-01T10:00' })
  await pickPoint()

  await userEvent.click(screen.getByRole('button', { name: 'Опубликовать' }))

  expect(await screen.findByText('Срок должен быть в будущем')).toBeInTheDocument()
  expect(posted).toBe(0)
})

test('restores draft after remount', async () => {
  const { unmount } = renderCreate()

  await userEvent.type(screen.getByLabelText('Название'), 'Черновик заказа')
  await userEvent.type(
    screen.getByLabelText('Описание'),
    'Описание сохранённого черновика',
  )

  await waitFor(
    () => {
      const raw = localStorage.getItem(STORAGE_KEYS.draft)
      expect(raw).not.toBeNull()
      expect(JSON.parse(raw as string)).toMatchObject({ title: 'Черновик заказа' })
    },
    { timeout: 3_000 },
  )

  unmount()
  renderCreate()

  expect(screen.getByLabelText('Название')).toHaveValue('Черновик заказа')
  expect(screen.getByLabelText('Описание')).toHaveValue(
    'Описание сохранённого черновика',
  )
})

test('uploads photo and keeps other photos when one fails', async () => {
  let uploads = 0
  server.use(
    http.post('/api/v1/uploads/images', () => {
      uploads += 1
      if (uploads === 1) {
        return HttpResponse.json({ detail: 'Ошибка загрузки' }, { status: 500 })
      }
      return HttpResponse.json({
        url: '/media/a.jpg',
        width: 100,
        height: 80,
        size: 12,
        content_type: 'image/jpeg',
      })
    }),
  )

  renderCreate()
  await userEvent.upload(screen.getByLabelText('Фотографии'), [
    imageFile('first.png'),
    imageFile('second.png'),
  ])

  expect(await screen.findByRole('button', { name: 'Повторить' })).toBeInTheDocument()
  expect(await screen.findByRole('img', { name: 'Фотография 1' })).toHaveAttribute(
    'src',
    '/media/a.jpg',
  )
  expect(screen.getByRole('img', { name: 'first.png' })).toBeInTheDocument()
  expect(uploads).toBe(2)
})

test('rejects a file larger than five megabytes before upload', async () => {
  let uploads = 0
  server.use(
    http.post('/api/v1/uploads/images', () => {
      uploads += 1
      return HttpResponse.json({
        url: '/media/a.jpg',
        width: 100,
        height: 80,
        size: 12,
        content_type: 'image/jpeg',
      })
    }),
  )

  renderCreate()
  const huge = new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'huge.png', {
    type: 'image/png',
  })

  await userEvent.upload(screen.getByLabelText('Фотографии'), huge)

  expect(await screen.findByText(/Файл больше 5 МБ/)).toBeInTheDocument()
  expect(uploads).toBe(0)
})

test('requires a point on the map before submit', async () => {
  let posted = 0
  server.use(
    http.post('/api/v1/orders/', () => {
      posted += 1
      return HttpResponse.json(order)
    }),
  )

  renderCreate()
  await fillBaseForm()

  await userEvent.click(screen.getByRole('button', { name: 'Опубликовать' }))

  expect(await screen.findByText('Поставьте точку на карте')).toBeInTheDocument()
  expect(posted).toBe(0)
})

test('creates an order, clears the draft and navigates to it', async () => {
  let payload: Record<string, unknown> | undefined
  server.use(
    http.post('/api/v1/orders/', async ({ request }) => {
      payload = (await request.json()) as Record<string, unknown>
      return HttpResponse.json({ ...order, id: 42, ...payload })
    }),
  )

  renderCreate()
  await fillBaseForm()
  await pickPoint()

  await userEvent.click(screen.getByRole('button', { name: 'Опубликовать' }))

  expect(await screen.findByText('Карточка заказа')).toBeInTheDocument()
  expect(screen.getByText('Заказ опубликован')).toBeInTheDocument()
  expect(payload).toMatchObject({
    title: 'Спилить сухое дерево',
    min_price: null,
    max_price: null,
    lat: 55.75,
    lon: 37.61,
    photos: [],
  })
  expect(new Date(payload?.deadline as string).getTime()).toBe(
    new Date(FUTURE_DEADLINE).getTime(),
  )
  expect(localStorage.getItem(STORAGE_KEYS.draft)).toBeNull()
})

test('restores the draft point and photos and publishes them', async () => {
  let payload: Record<string, unknown> | undefined
  server.use(
    http.post('/api/v1/orders/', async ({ request }) => {
      payload = (await request.json()) as Record<string, unknown>
      return HttpResponse.json({ ...order, id: 43, ...payload })
    }),
  )

  const draft = {
    title: 'Черновик с точкой',
    description: 'Описание черновика с точкой и фотографией',
    min_price: '1000',
    max_price: '2000',
    deadline: FUTURE_DEADLINE,
    address: 'Санкт-Петербург, ул. Тестовая, 1',
    tree_type: 'берёза',
    tree_height: '8',
    tree_diameter: '20',
    point: { lat: 59.9, lon: 30.3 },
    photos: ['/media/draft.jpg'],
  }
  localStorage.setItem(STORAGE_KEYS.draft, JSON.stringify(draft))

  renderCreate()

  expect(screen.getByLabelText('Название')).toHaveValue(draft.title)
  expect(screen.getByRole('img', { name: 'Фотография 1' })).toHaveAttribute(
    'src',
    '/media/draft.jpg',
  )
  expect(screen.getByRole('button', { name: 'Точка заказа' })).toBeInTheDocument()

  // The mount effect must not overwrite the restored point and photos.
  await new Promise((resolve) => setTimeout(resolve, 700))
  const stored = JSON.parse(localStorage.getItem(STORAGE_KEYS.draft) as string)
  expect(stored.point).toEqual(draft.point)
  expect(stored.photos).toEqual(draft.photos)

  await userEvent.click(screen.getByRole('button', { name: 'Опубликовать' }))

  expect(await screen.findByText('Карточка заказа')).toBeInTheDocument()
  expect(payload).toMatchObject({
    lat: 59.9,
    lon: 30.3,
    photos: ['/media/draft.jpg'],
    min_price: 1000,
    max_price: 2000,
  })
})

test('keeps every photo when uploads finish together', async () => {
  let payload: Record<string, unknown> | undefined
  const releases: Array<() => void> = []
  let uploads = 0
  server.use(
    http.post('/api/v1/uploads/images', async () => {
      await new Promise<void>((resolve) => {
        releases.push(resolve)
      })
      uploads += 1
      return HttpResponse.json({
        url: `/media/${uploads}.jpg`,
        width: 100,
        height: 80,
        size: 12,
        content_type: 'image/jpeg',
      })
    }),
    http.post('/api/v1/orders/', async ({ request }) => {
      payload = (await request.json()) as Record<string, unknown>
      return HttpResponse.json({ ...order, id: 44, ...payload })
    }),
  )

  renderCreate()
  await userEvent.upload(screen.getByLabelText('Фотографии'), [
    imageFile('first.png'),
    imageFile('second.png'),
  ])

  await waitFor(() => expect(releases).toHaveLength(2))
  // Resolve both in one batch: reading a render snapshot here used to drop one.
  await act(async () => {
    for (const release of releases) release()
  })

  expect(await screen.findByRole('img', { name: 'Фотография 1' })).toBeInTheDocument()
  expect(await screen.findByRole('img', { name: 'Фотография 2' })).toBeInTheDocument()
  // Finished uploads leave the local list, so no duplicate preview remains.
  expect(screen.queryByRole('img', { name: 'first.png' })).not.toBeInTheDocument()
  expect(screen.queryByRole('img', { name: 'second.png' })).not.toBeInTheDocument()

  await fillBaseForm()
  await pickPoint()
  await userEvent.click(screen.getByRole('button', { name: 'Опубликовать' }))

  expect(await screen.findByText('Карточка заказа')).toBeInTheDocument()
  expect(payload?.photos).toHaveLength(2)
  expect(payload?.photos).toEqual(
    expect.arrayContaining(['/media/1.jpg', '/media/2.jpg']),
  )
})

test('blocks publishing until photos finish uploading', async () => {
  let posted = 0
  let release: (() => void) | null = null
  server.use(
    http.post('/api/v1/uploads/images', async () => {
      await new Promise<void>((resolve) => {
        release = resolve
      })
      return HttpResponse.json({
        url: '/media/slow.jpg',
        width: 10,
        height: 10,
        size: 1,
        content_type: 'image/jpeg',
      })
    }),
    http.post('/api/v1/orders/', () => {
      posted += 1
      return HttpResponse.json(order)
    }),
  )

  renderCreate()
  await fillBaseForm()
  await pickPoint()
  await userEvent.upload(screen.getByLabelText('Фотографии'), imageFile('slow.png'))

  expect(await screen.findByText('Дождитесь загрузки фото')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Опубликовать' })).toBeDisabled()
  expect(posted).toBe(0)

  // The handler guard must also cover implicit submission (Enter).
  fireEvent.submit(document.querySelector('form') as HTMLFormElement)
  await waitFor(() => expect(posted).toBe(0))

  await act(async () => {
    release?.()
  })
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Опубликовать' })).toBeEnabled(),
  )
})

test('does not resurrect a photo removed while it was uploading', async () => {
  let release: (() => void) | null = null
  let posted: Record<string, unknown> | undefined
  server.use(
    http.post('/api/v1/uploads/images', async () => {
      await new Promise<void>((resolve) => {
        release = resolve
      })
      return HttpResponse.json({
        url: '/media/late.jpg',
        width: 10,
        height: 10,
        size: 1,
        content_type: 'image/jpeg',
      })
    }),
    http.post('/api/v1/orders/', async ({ request }) => {
      posted = (await request.json()) as Record<string, unknown>
      return HttpResponse.json(order)
    }),
  )

  renderCreate()
  await fillBaseForm()
  await pickPoint()
  await userEvent.upload(screen.getByLabelText('Фотографии'), imageFile('late.png'))

  expect(await screen.findByRole('img', { name: 'late.png' })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Убрать late.png' }))
  await act(async () => {
    release?.()
  })

  // The late success is ignored: no finished photo and an empty payload.
  expect(screen.queryByRole('img', { name: /Фотография/ })).not.toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Опубликовать' }))
  expect(await screen.findByText('Карточка заказа')).toBeInTheDocument()
  expect(posted?.photos).toEqual([])
})

test('saves an open order with PATCH and keeps another draft intact', async () => {
  let patched: Record<string, unknown> | undefined
  server.use(
    http.get('/api/v1/orders/1', () =>
      HttpResponse.json({ ...order, photos: ['/media/old.jpg'] }),
    ),
    http.patch('/api/v1/orders/1', async ({ request }) => {
      patched = (await request.json()) as Record<string, unknown>
      return HttpResponse.json({ ...order, ...patched })
    }),
  )
  localStorage.setItem(STORAGE_KEYS.draft, JSON.stringify({ title: 'Другой черновик' }))

  renderEdit(1)
  const title = await screen.findByLabelText('Название')
  await userEvent.clear(title)
  await userEvent.type(title, 'Обновлённый заголовок')
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))

  expect(await screen.findByText('Карточка заказа')).toBeInTheDocument()
  expect(patched).toMatchObject({
    title: 'Обновлённый заголовок',
    photos: ['/media/old.jpg'],
    lat: order.lat,
    lon: order.lon,
  })
  // Editing must not clear or rewrite the create-mode draft of another order.
  await new Promise((resolve) => setTimeout(resolve, 600))
  expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.draft) as string)).toEqual({
    title: 'Другой черновик',
  })
})

test('rejects a maximum price below the minimum', async () => {
  let posted = 0
  server.use(
    http.post('/api/v1/orders/', () => {
      posted += 1
      return HttpResponse.json(order)
    }),
  )

  renderCreate()
  await fillBaseForm()
  fireEvent.change(screen.getByLabelText('Цена от'), { target: { value: '5000' } })
  fireEvent.change(screen.getByLabelText('Цена до'), { target: { value: '1000' } })
  await pickPoint()

  await userEvent.click(screen.getByRole('button', { name: 'Опубликовать' }))

  expect(
    await screen.findByText('Максимальная цена не может быть меньше минимальной'),
  ).toBeInTheDocument()
  expect(posted).toBe(0)
})

test('edit mode prefills the order and disables fields when it is not open', async () => {
  server.use(
    http.get('/api/v1/orders/1', () =>
      HttpResponse.json({
        ...order,
        status: 'assigned',
        photos: ['/media/old.jpg'],
      }),
    ),
  )

  renderEdit(1)

  expect(await screen.findByLabelText('Название')).toHaveValue(order.title)
  expect(screen.getByRole('img', { name: 'Фотография 1' })).toHaveAttribute(
    'src',
    '/media/old.jpg',
  )
  expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
  expect(screen.getByText(/Редактирование недоступно/)).toBeInTheDocument()
})

test('admin can edit an order that is not open', async () => {
  useSession.setState({ user: { ...user, is_admin: true }, status: 'authenticated' })
  server.use(
    http.get('/api/v1/orders/1', () =>
      HttpResponse.json({ ...order, status: 'assigned', photos: [] }),
    ),
  )

  renderEdit(1)

  expect(await screen.findByLabelText('Название')).not.toBeDisabled()
  expect(screen.queryByText(/Редактирование недоступно/)).not.toBeInTheDocument()
})

test('locks an open order owned by another user', async () => {
  let patched = 0
  server.use(
    http.get('/api/v1/orders/1', () =>
      HttpResponse.json({ ...order, customer_id: 999 }),
    ),
    http.patch('/api/v1/orders/1', () => {
      patched += 1
      return HttpResponse.json(order)
    }),
  )

  renderEdit(1)

  const title = await screen.findByLabelText('Название')
  expect(title).toBeDisabled()
  expect(screen.getByLabelText('Описание')).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
  expect(screen.getByText(/другого пользователя/)).toBeInTheDocument()

  fireEvent.submit(document.querySelector('form') as HTMLFormElement)
  await waitFor(() => expect(patched).toBe(0))
})

test('admin can edit an order owned by another user', async () => {
  useSession.setState({ user: { ...user, is_admin: true }, status: 'authenticated' })
  server.use(
    http.get('/api/v1/orders/1', () =>
      HttpResponse.json({ ...order, customer_id: 999, status: 'assigned', photos: [] }),
    ),
  )

  renderEdit(1)

  const title = await screen.findByLabelText('Название')
  expect(title).not.toBeDisabled()
  expect(screen.queryByText(/только владелец/)).not.toBeInTheDocument()
})

test('shows a neutral retry state instead of a form when the profile is unavailable', async () => {
  useSession.setState({ user: null, status: 'authenticated' })
  server.use(
    http.get('/api/v1/orders/1', () => HttpResponse.json({ ...order, customer_id: 2 })),
    http.get('/api/v1/users/me', () => HttpResponse.json({ ...user, id: 2 })),
  )

  renderEdit(1)

  expect(await screen.findByText('Не удалось подтвердить доступ')).toBeInTheDocument()
  expect(screen.queryByLabelText('Название')).not.toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))

  expect(await screen.findByLabelText('Название')).toHaveValue(order.title)
})

test('persists and restores an edit draft per order without touching the create draft', async () => {
  server.use(
    http.get('/api/v1/orders/1', () => HttpResponse.json(order)),
    http.get('/api/v1/orders/2', () =>
      HttpResponse.json({ ...order, id: 2, title: 'Второй заказ' }),
    ),
  )
  localStorage.setItem(
    STORAGE_KEYS.draft,
    JSON.stringify({ title: 'Черновик нового заказа' }),
  )

  const first = renderEdit(1)
  const title = await screen.findByLabelText('Название')
  await userEvent.clear(title)
  await userEvent.type(title, 'Правка первого заказа')

  await waitFor(
    () => {
      const raw = localStorage.getItem(STORAGE_KEYS.editDrafts)
      expect(raw).not.toBeNull()
      expect(JSON.parse(raw as string)['1']).toMatchObject({
        title: 'Правка первого заказа',
      })
    },
    { timeout: 3_000 },
  )
  first.unmount()

  const second = renderEdit(2)
  const secondTitle = await screen.findByLabelText('Название')
  await waitFor(() => expect(secondTitle).toHaveValue('Второй заказ'))
  second.unmount()

  renderEdit(1)
  expect(await screen.findByLabelText('Название')).toHaveValue('Правка первого заказа')
  expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.draft) as string)).toEqual({
    title: 'Черновик нового заказа',
  })
})

test('clears only the saved order edit draft on success', async () => {
  server.use(
    http.get('/api/v1/orders/1', () => HttpResponse.json(order)),
    http.patch('/api/v1/orders/1', async ({ request }) => {
      const patched = (await request.json()) as Record<string, unknown>
      return HttpResponse.json({ ...order, ...patched })
    }),
  )
  localStorage.setItem(
    STORAGE_KEYS.draft,
    JSON.stringify({ title: 'Черновик нового заказа' }),
  )

  renderEdit(1)
  const title = await screen.findByLabelText('Название')
  await userEvent.clear(title)
  await userEvent.type(title, 'Сохранённая правка')
  await waitFor(
    () => {
      const stored = JSON.parse(
        localStorage.getItem(STORAGE_KEYS.editDrafts) ?? '{}',
      ) as Record<string, unknown>
      expect(stored['1']).toBeDefined()
    },
    { timeout: 3_000 },
  )

  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))

  expect(await screen.findByText('Карточка заказа')).toBeInTheDocument()
  expect(localStorage.getItem(STORAGE_KEYS.editDrafts)).toBeNull()
  expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.draft) as string)).toEqual({
    title: 'Черновик нового заказа',
  })
})

test('saves an order with an unchanged past deadline and omits it from PATCH', async () => {
  let patched: Record<string, unknown> | undefined
  const pastDeadline = '2020-01-01T10:00:00Z'
  server.use(
    http.get('/api/v1/orders/1', () =>
      HttpResponse.json({ ...order, deadline: pastDeadline }),
    ),
    http.patch('/api/v1/orders/1', async ({ request }) => {
      patched = (await request.json()) as Record<string, unknown>
      return HttpResponse.json({ ...order, deadline: pastDeadline, ...patched })
    }),
  )

  renderEdit(1)
  const title = await screen.findByLabelText('Название')
  await userEvent.clear(title)
  await userEvent.type(title, 'Заголовок без смены срока')
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))

  expect(await screen.findByText('Карточка заказа')).toBeInTheDocument()
  expect(patched).toMatchObject({ title: 'Заголовок без смены срока' })
  expect(patched).not.toHaveProperty('deadline')
})

test('rejects changing a deadline to a past date in edit mode', async () => {
  let patched = 0
  server.use(
    http.get('/api/v1/orders/1', () =>
      HttpResponse.json({ ...order, deadline: '2020-01-01T10:00:00Z' }),
    ),
    http.patch('/api/v1/orders/1', () => {
      patched += 1
      return HttpResponse.json(order)
    }),
  )

  renderEdit(1)
  const deadline = await screen.findByLabelText('Срок')
  fireEvent.change(deadline, { target: { value: '2019-05-01T10:00' } })
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))

  expect(await screen.findByText('Срок должен быть в будущем')).toBeInTheDocument()
  expect(patched).toBe(0)
})

test('shows a localized server error when saving is rejected', async () => {
  server.use(
    http.get('/api/v1/orders/1', () => HttpResponse.json(order)),
    http.patch('/api/v1/orders/1', () =>
      HttpResponse.json(
        {
          detail: 'Недостаточно прав для редактирования заказа',
          error_code: 'order_access_denied',
        },
        { status: 403 },
      ),
    ),
  )

  renderEdit(1)
  const title = await screen.findByLabelText('Название')
  await userEvent.clear(title)
  await userEvent.type(title, 'Попытка правки')
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Недостаточно прав для редактирования заказа',
  )
})

test('shows a localized server validation error from a 422 response', async () => {
  server.use(
    http.get('/api/v1/orders/1', () => HttpResponse.json(order)),
    http.patch('/api/v1/orders/1', () =>
      HttpResponse.json(
        {
          detail: [
            {
              msg: 'max_price должен быть больше или равен min_price',
              loc: ['body', 'max_price'],
            },
          ],
        },
        { status: 422 },
      ),
    ),
  )

  renderEdit(1)
  const title = await screen.findByLabelText('Название')
  await userEvent.clear(title)
  await userEvent.type(title, 'Попытка правки')
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'max_price должен быть больше или равен min_price',
  )
})
