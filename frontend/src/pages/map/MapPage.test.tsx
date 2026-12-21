import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { ToastProvider } from '@/app/providers'
import type { Order } from '@/api/types'
import { setRoleMode } from '@/features/switch-role/model'
import { STORAGE_KEYS } from '@/shared/lib/storage'
import { mapApi, resetMapApi } from '@/test/mapMocks'
import { server } from '@/test/msw'
import { MapPage } from './MapPage'

vi.mock('react-leaflet', () => import('@/test/mapMocks'))
vi.mock('@/widgets/map/MarkerClusterGroup', () => import('@/test/mapMocks'))

const point = { lat: 55.75, lon: 37.61 }

const order: Order = {
  id: 1,
  title: 'Спилить сухое дерево',
  description: 'Дерево во дворе',
  min_price: 2000,
  max_price: 3000,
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
  customer_id: 2,
  accepted_proposal_id: null,
  lat: 55.7658,
  lon: 37.6173,
  proposals_count: 3,
}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))

beforeEach(() => {
  resetMapApi()
  setRoleMode('customer')
  localStorage.setItem(STORAGE_KEYS.point, JSON.stringify(point))
  server.use(
    http.get('/api/v1/users/me/auto-search', () => HttpResponse.json(null)),
  )
})

afterEach(() => {
  server.resetHandlers()
  localStorage.clear()
  Reflect.deleteProperty(navigator, 'geolocation')
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
})

afterAll(() => server.close())

const emptyPage = http.get('/api/v1/orders/available', () =>
  HttpResponse.json([], { headers: { 'X-Total-Count': '0' } }),
)

const pageWithOrder = http.get('/api/v1/orders/available', () =>
  HttpResponse.json([order], { headers: { 'X-Total-Count': '1' } }),
)

/** Mirrors TestProviders but also mounts a location probe for navigation checks. */
function LocationProbe() {
  const location = useLocation()
  return <p data-testid="location">{`${location.pathname}${location.search}`}</p>
}

function renderMap(initialEntry = '/map') {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  })

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <ToastProvider>
          <LocationProbe />
          <Routes>
            <Route path="/map" element={<MapPage />} />
            <Route path="*" element={<p>Другая страница</p>} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/** jsdom has no geolocation: tests install the minimal shape the model uses. */
function mockGeolocation(getCurrentPosition: Geolocation['getCurrentPosition']): void {
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { getCurrentPosition },
  })
}

function position(lat: number, lon: number): GeolocationPosition {
  return {
    coords: {
      latitude: lat,
      longitude: lon,
      accuracy: 5,
      altitude: null,
      altitudeAccuracy: null,
      heading: null,
      speed: null,
    },
    timestamp: Date.now(),
  } as GeolocationPosition
}

function positionError(): GeolocationPositionError {
  return {
    code: 1,
    message: 'denied',
    PERMISSION_DENIED: 1,
    POSITION_UNAVAILABLE: 2,
    TIMEOUT: 3,
  } as GeolocationPositionError
}

function cardRoot(): Element | null {
  return (
    screen
      .getByText(/Спилить сухое дерево/)
      .closest('[role="listitem"]')
      ?.firstElementChild ?? null
  )
}

test('renders orders as links and highlights the card while hovered', async () => {
  server.use(pageWithOrder)

  renderMap()

  const link = await screen.findByRole('link', { name: /Спилить сухое дерево/ })
  expect(link).toHaveAttribute('href', '/orders/1')
  expect(cardRoot()).not.toHaveClass('ring-2')

  const wrapper = screen.getByText('Спилить сухое дерево').closest('[data-order-id]')!
  fireEvent.mouseEnter(wrapper)
  expect(cardRoot()).toHaveClass('ring-2')

  fireEvent.mouseLeave(wrapper)
  expect(cardRoot()).not.toHaveClass('ring-2')
})

test('clicking an order card opens the order details', async () => {
  server.use(pageWithOrder)

  renderMap()
  const link = await screen.findByRole('link', { name: /Спилить сухое дерево/ })

  await userEvent.click(link)

  expect(screen.getByTestId('location')).toHaveTextContent('/orders/1')
})

test('clicking a map marker opens the order details', async () => {
  server.use(pageWithOrder)

  renderMap()
  await screen.findByRole('link', { name: /Спилить сухое дерево/ })

  await userEvent.click(screen.getByRole('button', { name: '2\u00A0000\u00A0₽' }))

  expect(screen.getByTestId('location')).toHaveTextContent('/orders/1')
})

test('the respond button opens the dialog without navigating away', async () => {
  setRoleMode('executor')
  server.use(pageWithOrder)

  renderMap()
  await screen.findByRole('link', { name: /Спилить сухое дерево/ })
  await userEvent.click(screen.getByRole('button', { name: 'Откликнуться' }))

  expect(screen.getByRole('dialog')).toBeInTheDocument()
  expect(screen.getByTestId('location')).toHaveTextContent('/map')
})

test('asks for a point, then searches around the picked one', async () => {
  localStorage.clear()
  Reflect.deleteProperty(navigator, 'geolocation')
  server.use(pageWithOrder)

  renderMap()

  expect(screen.getByText('Выберите точку на карте')).toBeInTheDocument()
  expect(screen.getByText(/введите координаты или разрешите геолокацию/)).toBeInTheDocument()
  const searchHere = screen.getByRole('button', { name: 'Искать здесь' })
  expect(searchHere).toBeDisabled()

  act(() => {
    mapApi.click?.({ latlng: { lat: 55.7, lng: 37.6 } })
  })

  expect(screen.getByRole('button', { name: 'Точка поиска' })).toBeInTheDocument()
  expect(screen.getByText('Искать здесь?')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Искать здесь' })).toBeEnabled()

  await userEvent.click(screen.getByRole('button', { name: 'Искать здесь' }))

  await screen.findByText('Спилить сухое дерево')
  expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.point) ?? 'null')).toEqual({
    lat: 55.7,
    lon: 37.6,
  })
})

test('a new point can be picked while filters are active and keeps the query', async () => {
  const requests: URL[] = []
  server.use(
    http.get('/api/v1/orders/available', ({ request }) => {
      requests.push(new URL(request.url))
      return HttpResponse.json([order], { headers: { 'X-Total-Count': '1' } })
    }),
  )

  renderMap('/map?radius=25&q=спил')
  await screen.findByRole('link', { name: /Спилить сухое дерево/ })

  act(() => {
    mapApi.click?.({ latlng: { lat: 55.7, lng: 37.6 } })
  })

  expect(screen.getByRole('button', { name: 'Точка поиска' })).toBeInTheDocument()
  expect(screen.getByText('Новая точка поиска')).toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: 'Искать здесь' }))

  await vi.waitFor(() => {
    const last = requests.at(-1)
    expect(last?.searchParams.get('user_lat')).toBe('55.7')
    expect(last?.searchParams.get('user_lon')).toBe('37.6')
    expect(last?.searchParams.get('radius_km')).toBe('25')
    expect(last?.searchParams.get('search')).toBe('спил')
  })
  expect(screen.getByTestId('location')).toHaveTextContent('/map?radius=25&q=спил')
  expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.point) ?? 'null')).toEqual({
    lat: 55.7,
    lon: 37.6,
  })
})

test('a draft point can be cancelled without moving the search', async () => {
  server.use(pageWithOrder)

  renderMap('/map?radius=25')
  await screen.findByRole('link', { name: /Спилить сухое дерево/ })

  act(() => {
    mapApi.click?.({ latlng: { lat: 55.7, lng: 37.6 } })
  })
  expect(screen.getByRole('button', { name: 'Точка поиска' })).toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: 'Отмена' }))

  expect(screen.queryByRole('button', { name: 'Точка поиска' })).not.toBeInTheDocument()
  expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.point) ?? 'null')).toEqual(point)
})

test('coordinates typed on a keyboard set the search point', async () => {
  const requests: URL[] = []
  server.use(
    http.get('/api/v1/orders/available', ({ request }) => {
      requests.push(new URL(request.url))
      return HttpResponse.json([], { headers: { 'X-Total-Count': '0' } })
    }),
  )

  renderMap('/map?radius=25')
  await screen.findByText('В радиусе 25 км заказов нет')

  await userEvent.click(screen.getByRole('button', { name: 'Координаты' }))
  const latInput = screen.getByLabelText('Широта')
  const lonInput = screen.getByLabelText('Долгота')
  await userEvent.clear(latInput)
  await userEvent.type(latInput, '59,93')
  await userEvent.clear(lonInput)
  await userEvent.type(lonInput, '30,33')
  await userEvent.click(screen.getByRole('button', { name: 'Применить координаты' }))

  await vi.waitFor(() => {
    const last = requests.at(-1)
    expect(last?.searchParams.get('user_lat')).toBe('59.93')
    expect(last?.searchParams.get('user_lon')).toBe('30.33')
    expect(last?.searchParams.get('radius_km')).toBe('25')
  })
  expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.point) ?? 'null')).toEqual({
    lat: 59.93,
    lon: 30.33,
  })
})

test('invalid coordinates show an accessible error and keep the point', async () => {
  server.use(pageWithOrder)

  renderMap()
  await screen.findByRole('link', { name: /Спилить сухое дерево/ })

  await userEvent.click(screen.getByRole('button', { name: 'Координаты' }))
  const latInput = screen.getByLabelText('Широта')
  await userEvent.clear(latInput)
  await userEvent.type(latInput, '120')
  await userEvent.click(screen.getByRole('button', { name: 'Применить координаты' }))

  expect(await screen.findByRole('alert')).toHaveTextContent('Широта должна быть от −90 до 90')
  expect(latInput).toHaveAttribute('aria-invalid', 'true')
  expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.point) ?? 'null')).toEqual(point)
})

test('shows a loading status while orders are being fetched', async () => {
  let release: () => void = () => {}
  server.use(
    http.get(
      '/api/v1/orders/available',
      () =>
        new Promise<Response>((resolve) => {
          release = () =>
            resolve(HttpResponse.json([], { headers: { 'X-Total-Count': '0' } }))
        }),
    ),
  )

  renderMap()

  expect(await screen.findByRole('status')).toHaveTextContent('Загружаем заказы…')
  await act(async () => {
    release()
  })
})

test('shows an error state with a retry action', async () => {
  server.use(
    http.get('/api/v1/orders/available', () => new HttpResponse(null, { status: 500 })),
  )

  renderMap()

  expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить заказы')
  expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument()
})

test('a customer without orders is pointed to «Мои заказы»', async () => {
  setRoleMode('customer')
  server.use(emptyPage)

  renderMap()

  expect(await screen.findByText('В радиусе 10 км заказов нет')).toBeInTheDocument()
  expect(
    screen.getByText(/Нажмите на карту, чтобы выбрать другую точку, или увеличьте радиус/),
  ).toBeInTheDocument()
  expect(screen.getByText(/Карта показывает заказы других заказчиков/)).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Мои заказы' })).toHaveAttribute(
    'href',
    '/my/orders',
  )
})

test('an executor without orders keeps the generic empty state', async () => {
  setRoleMode('executor')
  server.use(emptyPage)

  renderMap()

  expect(await screen.findByText('В радиусе 10 км заказов нет')).toBeInTheDocument()
  expect(
    screen.getByText(/Нажмите на карту, чтобы выбрать другую точку, или увеличьте радиус/),
  ).toBeInTheDocument()
  expect(screen.queryByText(/Карта показывает заказы других заказчиков/)).not.toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'Мои заказы' })).not.toBeInTheDocument()
})

test('shows «Показано X из N», loads the next page and merges markers', async () => {
  const makeOrder = (id: number): Order => ({
    ...order,
    id,
    title: `Заказ ${id}`,
    min_price: 1000 + id,
    max_price: null,
    lat: 55.75 + id * 0.001,
    lon: 37.61 + id * 0.001,
  })
  const requestedPages: string[] = []
  server.use(
    http.get('/api/v1/orders/available', ({ request }) => {
      const page = new URL(request.url).searchParams.get('page') ?? '1'
      requestedPages.push(page)
      const ids =
        page === '1'
          ? Array.from({ length: 20 }, (_, index) => index + 1)
          : Array.from({ length: 5 }, (_, index) => index + 21)
      return HttpResponse.json(ids.map(makeOrder), {
        headers: { 'X-Total-Count': '25' },
      })
    }),
  )

  renderMap()

  expect(await screen.findByText('Показано 20 из 25')).toBeInTheDocument()
  const cluster = screen.getByTestId('marker-cluster')
  expect(within(cluster).getAllByRole('button')).toHaveLength(20)

  await userEvent.click(screen.getByRole('button', { name: 'Показать ещё' }))

  expect(await screen.findByText('25 заказов')).toBeInTheDocument()
  await vi.waitFor(() => {
    expect(within(cluster).getAllByRole('button')).toHaveLength(25)
  })
  expect(requestedPages).toEqual(['1', '2'])
  expect(screen.queryByRole('button', { name: 'Показать ещё' })).not.toBeInTheDocument()
})

test('the location button searches around the fresh point', async () => {
  mockGeolocation((success) => success(position(50, 30)))

  const requests: URL[] = []
  server.use(
    http.get('/api/v1/orders/available', ({ request }) => {
      requests.push(new URL(request.url))
      return HttpResponse.json([], { headers: { 'X-Total-Count': '0' } })
    }),
  )

  renderMap()

  await screen.findByText('В радиусе 10 км заказов нет')
  await userEvent.click(screen.getByRole('button', { name: 'Моё местоположение' }))

  await vi.waitFor(() => {
    const last = requests.at(-1)
    expect(last?.searchParams.get('user_lat')).toBe('50')
    expect(last?.searchParams.get('user_lon')).toBe('30')
  })
  expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.point) ?? 'null')).toEqual({
    lat: 50,
    lon: 30,
  })
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('the location button is busy while asking and ignores repeat clicks', async () => {
  const pending: { success: PositionCallback | null } = { success: null }
  const getCurrentPosition = vi.fn((success: PositionCallback) => {
    pending.success = success
  })
  mockGeolocation(getCurrentPosition)

  server.use(pageWithOrder)

  renderMap()

  await screen.findByText('Спилить сухое дерево')
  const button = screen.getByRole('button', { name: 'Моё местоположение' })

  await userEvent.click(button)

  expect(button).toBeDisabled()
  expect(button).toHaveAttribute('aria-busy', 'true')

  fireEvent.click(button)
  expect(getCurrentPosition).toHaveBeenCalledTimes(1)

  await act(async () => {
    pending.success?.(position(50, 30))
  })

  await vi.waitFor(() => expect(button).toBeEnabled())
})

test('a draft picked while geolocation is pending is not cleared by its result', async () => {
  const pending: { success: PositionCallback | null } = { success: null }
  mockGeolocation(
    vi.fn((success: PositionCallback) => {
      pending.success = success
    }) as unknown as Geolocation['getCurrentPosition'],
  )
  server.use(pageWithOrder)

  renderMap()
  await screen.findByRole('link', { name: /Спилить сухое дерево/ })

  await userEvent.click(screen.getByRole('button', { name: 'Моё местоположение' }))
  act(() => {
    mapApi.click?.({ latlng: { lat: 55.7, lng: 37.6 } })
  })

  await act(async () => {
    pending.success?.(position(50, 30))
  })

  await vi.waitFor(() =>
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.point) ?? 'null')).toEqual({
      lat: 50,
      lon: 30,
    }),
  )
  expect(screen.getByRole('button', { name: 'Точка поиска' })).toBeInTheDocument()
  expect(await screen.findByText('Новая точка поиска')).toBeInTheDocument()
})

test('a denied geolocation keeps the map and reports it inline', async () => {
  mockGeolocation((_success, error) => error?.(positionError()))

  server.use(pageWithOrder)

  renderMap()

  await screen.findByText('Спилить сухое дерево')
  await userEvent.click(screen.getByRole('button', { name: 'Моё местоположение' }))

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Доступ к геолокации запрещён',
  )
  expect(screen.getByText('Спилить сухое дерево')).toBeInTheDocument()
  expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.point) ?? 'null')).toEqual(point)
})

test('responds to an order directly from the map and shows a chat toast', async () => {
  setRoleMode('executor')
  let posted = 0
  server.use(
    pageWithOrder,
    http.post('/api/v1/orders/1/proposals', async ({ request }) => {
      posted += 1
      const body = (await request.json()) as { proposed_price: number }
      return HttpResponse.json({
        id: 40,
        proposed_price: body.proposed_price,
        message: null,
        created_at: '2026-12-20T10:00:00Z',
        order_id: 1,
        executor_id: 3,
        status: 'pending',
      })
    }),
  )

  renderMap()

  await screen.findByText('Спилить сухое дерево')
  await userEvent.click(screen.getByRole('button', { name: 'Откликнуться' }))

  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByText('Спилить сухое дерево')).toBeInTheDocument()
  await userEvent.type(within(dialog).getByLabelText('Ваша цена'), '2500')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Откликнуться' }))

  await vi.waitFor(() => expect(posted).toBe(1))
  expect(await screen.findByText('Отклик отправлен')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Перейти в чат' })).toBeInTheDocument()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('auto-search switch is shown on the map only in executor mode', async () => {
  let autoSearchGets = 0
  server.use(
    emptyPage,
    http.get('/api/v1/users/me/auto-search', () => {
      autoSearchGets += 1
      return HttpResponse.json(null)
    }),
  )

  const { unmount } = renderMap()
  expect(await screen.findByText('В радиусе 10 км заказов нет')).toBeInTheDocument()
  expect(screen.queryByRole('switch', { name: 'Автопоиск' })).not.toBeInTheDocument()
  expect(autoSearchGets).toBe(0)
  unmount()

  setRoleMode('executor')
  renderMap()

  const toggle = await screen.findByRole('switch', { name: 'Автопоиск' })
  await vi.waitFor(() => expect(toggle).toBeEnabled())
  expect(autoSearchGets).toBe(1)
  expect(toggle).toHaveAttribute('aria-checked', 'false')
})

test('hides «Увеличить радиус» once the radius is at its maximum', async () => {
  server.use(emptyPage)

  renderMap('/map?radius=50')

  expect(await screen.findByText('В радиусе 50 км заказов нет')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Увеличить радиус' })).not.toBeInTheDocument()
})

test('map response dialog asks customer-mode visitors to switch to executor', async () => {
  server.use(pageWithOrder)

  renderMap()

  await screen.findByText('Спилить сухое дерево')
  await userEvent.click(screen.getByRole('button', { name: 'Откликнуться' }))

  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByText(/режиме заказчика/)).toBeInTheDocument()
  expect(within(dialog).queryByLabelText('Ваша цена')).not.toBeInTheDocument()

  await userEvent.click(
    within(dialog).getByRole('button', { name: 'Перейти в режим исполнителя' }),
  )

  expect(within(dialog).getByLabelText('Ваша цена')).toBeInTheDocument()
})
