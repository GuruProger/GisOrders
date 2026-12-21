import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { enablePushSubscription } from '@/features/notifications/push'
import { setRoleMode } from '@/features/switch-role/model'
import { server } from '@/test/msw'
import { TestProviders } from '@/test/providers'
import { AutoSearchToggle } from './AutoSearchToggle'

vi.mock('@/features/notifications/push', () => ({
  enablePushSubscription: vi.fn(),
}))

const POINT = { lat: 55.75, lon: 37.61 }
const AUTO_SEARCH_URL = '/api/v1/users/me/auto-search'

const switchControl = () => screen.getByRole('switch', { name: 'Автопоиск' })

function renderToggle(
  point: { lat: number; lon: number } | null = POINT,
  radiusKm = 10,
) {
  return render(
    <TestProviders>
      <AutoSearchToggle point={point} radiusKm={radiusKm} />
    </TestProviders>,
  )
}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))

beforeEach(() => {
  setRoleMode('executor')
  localStorage.clear()
  vi.mocked(enablePushSubscription).mockReset()
})

afterEach(() => {
  server.resetHandlers()
  setRoleMode('customer')
  localStorage.clear()
})

afterAll(() => server.close())

test('renders nothing in customer mode', () => {
  setRoleMode('customer')
  renderToggle()

  expect(screen.queryByRole('switch', { name: 'Автопоиск' })).not.toBeInTheDocument()
})

test('is disabled and shows a visible reason when there is no point', async () => {
  let gets = 0
  server.use(
    http.get(AUTO_SEARCH_URL, () => {
      gets += 1
      return HttpResponse.json(null)
    }),
  )

  renderToggle(null)
  const toggle = switchControl()

  await vi.waitFor(() => expect(gets).toBe(1))
  await vi.waitFor(() => expect(toggle).not.toHaveAttribute('aria-busy'))
  expect(toggle).toBeDisabled()
  expect(toggle).toHaveTextContent('Автопоиск')

  // The reason must be visible text linked to the switch, not only a `title`
  // tooltip that mobile and screen-reader users never see.
  const hint = screen.getByText('Укажите точку поиска, чтобы включить автопоиск')
  expect(hint).toBeVisible()
  expect(toggle).toHaveAccessibleDescription(
    'Укажите точку поиска, чтобы включить автопоиск',
  )
  expect(toggle).toHaveAttribute('aria-describedby', hint.id)
  expect(toggle).not.toHaveAttribute('title')
})

test('enabling asks for push, PUTs the current area and flips the switch on', async () => {
  const events: string[] = []
  let putBody: unknown = null
  let contentType: string | null = null
  server.use(
    http.get(AUTO_SEARCH_URL, () => HttpResponse.json(null)),
    http.put(AUTO_SEARCH_URL, async ({ request }) => {
      events.push('put')
      putBody = await request.json()
      contentType = request.headers.get('content-type')
      return HttpResponse.json({ enabled: true, lat: POINT.lat, lon: POINT.lon, radius_km: 10 })
    }),
  )
  vi.mocked(enablePushSubscription).mockImplementation(async () => {
    events.push('push')
    return 'subscribed'
  })

  renderToggle()
  const toggle = switchControl()
  await vi.waitFor(() => expect(toggle).toBeEnabled())
  await userEvent.click(toggle)

  await vi.waitFor(() => expect(events).toEqual(['push', 'put']))
  await vi.waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
  expect(putBody).toEqual({ lat: POINT.lat, lon: POINT.lon, radius_km: 10 })
  expect(contentType).toContain('application/json')
  expect(await screen.findByText('Автопоиск включён')).toBeInTheDocument()
  // A single status line replaces the old green button + overlapping toast.
  expect(screen.getAllByText('Автопоиск включён')).toHaveLength(1)
})

test('a denied push permission shows persistent guidance and can be retried', async () => {
  let puts = 0
  server.use(
    http.get(AUTO_SEARCH_URL, () => HttpResponse.json(null)),
    http.put(AUTO_SEARCH_URL, () => {
      puts += 1
      return HttpResponse.json({ enabled: true, lat: POINT.lat, lon: POINT.lon, radius_km: 10 })
    }),
  )
  vi.mocked(enablePushSubscription).mockResolvedValue('denied')

  renderToggle()
  const toggle = switchControl()
  await vi.waitFor(() => expect(toggle).toBeEnabled())
  await userEvent.click(toggle)

  const alert = await screen.findByRole('alert')
  expect(alert).toHaveTextContent('Разрешите уведомления в браузере')
  expect(alert).toHaveTextContent('в настройках браузера')
  expect(puts).toBe(0)
  expect(toggle).toHaveAttribute('aria-checked', 'false')
  expect(enablePushSubscription).toHaveBeenCalledTimes(1)
  // The guidance is announced with the switch, not only in a 4 s toast.
  expect(toggle).toHaveAttribute('aria-describedby', alert.id)

  // Retry from the persistent action once notifications were allowed in the
  // browser settings.
  vi.mocked(enablePushSubscription).mockResolvedValue('subscribed')
  await userEvent.click(
    screen.getByRole('button', { name: 'Повторить включение автопоиска' }),
  )

  await vi.waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
  expect(puts).toBe(1)
  expect(
    screen.queryByText('Разрешите уведомления в браузере'),
  ).not.toBeInTheDocument()
})

test('persisted auto-search renders the switch on without a redundant PUT', async () => {
  let puts = 0
  server.use(
    http.get(AUTO_SEARCH_URL, () =>
      HttpResponse.json({ enabled: true, lat: POINT.lat, lon: POINT.lon, radius_km: 10 }),
    ),
    http.put(AUTO_SEARCH_URL, () => {
      puts += 1
      return HttpResponse.json({ enabled: true, lat: POINT.lat, lon: POINT.lon, radius_km: 10 })
    }),
  )

  renderToggle()
  const toggle = switchControl()

  await vi.waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
  await vi.waitFor(() => expect(toggle).toBeEnabled())
  expect(puts).toBe(0)
})

test('toggling off DELETEs auto-search and shows the switch off', async () => {
  let deletes = 0
  let puts = 0
  server.use(
    http.get(AUTO_SEARCH_URL, () =>
      HttpResponse.json({ enabled: true, lat: POINT.lat, lon: POINT.lon, radius_km: 10 }),
    ),
    http.delete(AUTO_SEARCH_URL, () => {
      deletes += 1
      return new HttpResponse(null, { status: 204 })
    }),
    http.put(AUTO_SEARCH_URL, () => {
      puts += 1
      return HttpResponse.json({ enabled: true, lat: POINT.lat, lon: POINT.lon, radius_km: 10 })
    }),
  )

  renderToggle()
  const toggle = switchControl()
  await vi.waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
  await vi.waitFor(() => expect(toggle).toBeEnabled())
  await userEvent.click(toggle)

  await vi.waitFor(() => expect(deletes).toBe(1))
  await vi.waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'))
  expect(await screen.findByText('Автопоиск выключен')).toBeInTheDocument()
  expect(puts).toBe(0)
})

function ToggleHarness() {
  const [state, setState] = useState({
    point: POINT,
    radiusKm: 10,
  })

  return (
    <div>
      <AutoSearchToggle point={state.point} radiusKm={state.radiusKm} />
      <button
        type="button"
        onClick={() => setState({ point: { ...POINT }, radiusKm: 10 })}
      >
        same
      </button>
      <button
        type="button"
        onClick={() => setState({ point: { lat: 56.1, lon: 38.2 }, radiusKm: 10 })}
      >
        move
      </button>
      <button
        type="button"
        onClick={() => setState((current) => ({ ...current, radiusKm: 25 }))}
      >
        widen
      </button>
      <button
        type="button"
        onClick={() => setState((current) => ({ ...current, radiusKm: 25.6 }))}
      >
        precise
      </button>
      <button
        type="button"
        onClick={() => setState((current) => ({ ...current, radiusKm: 80 }))}
      >
        huge
      </button>
    </div>
  )
}

test('syncs PUT when the point or radius changes while enabled', async () => {
  const bodies: { lat: number; lon: number; radius_km: number }[] = []
  server.use(
    http.get(AUTO_SEARCH_URL, () =>
      HttpResponse.json({ enabled: true, lat: POINT.lat, lon: POINT.lon, radius_km: 10 }),
    ),
    http.put(AUTO_SEARCH_URL, async ({ request }) => {
      const body = (await request.json()) as { lat: number; lon: number; radius_km: number }
      bodies.push(body)
      return HttpResponse.json({ enabled: true, ...body })
    }),
  )

  render(
    <TestProviders>
      <ToggleHarness />
    </TestProviders>,
  )

  const toggle = switchControl()
  await vi.waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
  await vi.waitFor(() => expect(toggle).toBeEnabled())

  // A fresh point object with the same coordinates must not cause a PUT.
  await userEvent.click(screen.getByRole('button', { name: 'same' }))
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect(bodies).toEqual([])

  await userEvent.click(screen.getByRole('button', { name: 'move' }))
  await vi.waitFor(() =>
    expect(bodies).toEqual([{ lat: 56.1, lon: 38.2, radius_km: 10 }]),
  )
  await vi.waitFor(() => expect(toggle).toBeEnabled())

  await userEvent.click(screen.getByRole('button', { name: 'widen' }))
  await vi.waitFor(() =>
    expect(bodies).toEqual([
      { lat: 56.1, lon: 38.2, radius_km: 10 },
      { lat: 56.1, lon: 38.2, radius_km: 25 },
    ]),
  )
})

test('a saved row with enabled false keeps the switch off and never auto-syncs', async () => {
  let puts = 0
  server.use(
    http.get(AUTO_SEARCH_URL, () =>
      HttpResponse.json({ enabled: false, lat: POINT.lat, lon: POINT.lon, radius_km: 10 }),
    ),
    http.put(AUTO_SEARCH_URL, () => {
      puts += 1
      return HttpResponse.json({ enabled: true, lat: POINT.lat, lon: POINT.lon, radius_km: 10 })
    }),
  )

  render(
    <TestProviders>
      <ToggleHarness />
    </TestProviders>,
  )

  const toggle = switchControl()
  await vi.waitFor(() => expect(toggle).toBeEnabled())
  expect(toggle).toHaveAttribute('aria-checked', 'false')

  await userEvent.click(screen.getByRole('button', { name: 'move' }))
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect(puts).toBe(0)
  expect(toggle).toHaveAttribute('aria-checked', 'false')
})

test('navigating with a different default radius does not overwrite the saved radius', async () => {
  const bodies: { lat: number; lon: number; radius_km: number }[] = []
  server.use(
    http.get(AUTO_SEARCH_URL, () =>
      HttpResponse.json({ enabled: true, lat: POINT.lat, lon: POINT.lon, radius_km: 25 }),
    ),
    http.put(AUTO_SEARCH_URL, async ({ request }) => {
      const body = (await request.json()) as { lat: number; lon: number; radius_km: number }
      bodies.push(body)
      return HttpResponse.json({ enabled: true, ...body })
    }),
  )

  const first = renderToggle(POINT, 10)
  await vi.waitFor(() =>
    expect(switchControl()).toHaveAttribute('aria-checked', 'true'),
  )
  await vi.waitFor(() => expect(switchControl()).toBeEnabled())
  first.unmount()

  renderToggle(POINT, 50)
  await vi.waitFor(() =>
    expect(switchControl()).toHaveAttribute('aria-checked', 'true'),
  )
  await vi.waitFor(() => expect(switchControl()).toBeEnabled())
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect(bodies).toEqual([])
})

test('moving the point after mounting keeps the saved radius', async () => {
  const bodies: { lat: number; lon: number; radius_km: number }[] = []
  server.use(
    http.get(AUTO_SEARCH_URL, () =>
      HttpResponse.json({ enabled: true, lat: POINT.lat, lon: POINT.lon, radius_km: 25 }),
    ),
    http.put(AUTO_SEARCH_URL, async ({ request }) => {
      const body = (await request.json()) as { lat: number; lon: number; radius_km: number }
      bodies.push(body)
      return HttpResponse.json({ enabled: true, ...body })
    }),
  )

  render(
    <TestProviders>
      <ToggleHarness />
    </TestProviders>,
  )

  const toggle = switchControl()
  await vi.waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
  await vi.waitFor(() => expect(toggle).toBeEnabled())
  expect(bodies).toEqual([])

  await userEvent.click(screen.getByRole('button', { name: 'move' }))
  await vi.waitFor(() =>
    expect(bodies).toEqual([{ lat: 56.1, lon: 38.2, radius_km: 25 }]),
  )
})

test('rounds and clamps the radius before saving', async () => {
  const bodies: { lat: number; lon: number; radius_km: number }[] = []
  server.use(
    http.get(AUTO_SEARCH_URL, () =>
      HttpResponse.json({ enabled: true, lat: POINT.lat, lon: POINT.lon, radius_km: 10 }),
    ),
    http.put(AUTO_SEARCH_URL, async ({ request }) => {
      const body = (await request.json()) as { lat: number; lon: number; radius_km: number }
      bodies.push(body)
      return HttpResponse.json({ enabled: true, ...body })
    }),
  )

  render(
    <TestProviders>
      <ToggleHarness />
    </TestProviders>,
  )

  const toggle = switchControl()
  await vi.waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
  await vi.waitFor(() => expect(toggle).toBeEnabled())

  await userEvent.click(screen.getByRole('button', { name: 'precise' }))
  await vi.waitFor(() =>
    expect(bodies).toEqual([{ lat: POINT.lat, lon: POINT.lon, radius_km: 26 }]),
  )
  await vi.waitFor(() => expect(toggle).toBeEnabled())

  await userEvent.click(screen.getByRole('button', { name: 'huge' }))
  await vi.waitFor(() =>
    expect(bodies).toEqual([
      { lat: POINT.lat, lon: POINT.lon, radius_km: 26 },
      { lat: POINT.lat, lon: POINT.lon, radius_km: 50 },
    ]),
  )
})

test('a failed auto-search GET shows an error with retry and disables the switch', async () => {
  let gets = 0
  server.use(
    http.get(AUTO_SEARCH_URL, () => {
      gets += 1
      if (gets === 1) return new HttpResponse(null, { status: 500 })
      return HttpResponse.json({ enabled: true, lat: POINT.lat, lon: POINT.lon, radius_km: 10 })
    }),
  )

  renderToggle()
  const toggle = switchControl()

  expect(await screen.findByText('Не удалось загрузить автопоиск')).toBeInTheDocument()
  expect(toggle).toBeDisabled()
  expect(toggle).toHaveAttribute('aria-checked', 'false')

  await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))

  await vi.waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
  await vi.waitFor(() => expect(toggle).toBeEnabled())
  expect(screen.queryByText('Не удалось загрузить автопоиск')).not.toBeInTheDocument()
  expect(gets).toBe(2)
})

test('a failed sync keeps the failed area, does not loop and can be retried', async () => {
  let puts = 0
  const bodies: { lat: number; lon: number; radius_km: number }[] = []
  server.use(
    http.get(AUTO_SEARCH_URL, () =>
      HttpResponse.json({ enabled: true, lat: POINT.lat, lon: POINT.lon, radius_km: 10 }),
    ),
    http.put(AUTO_SEARCH_URL, async ({ request }) => {
      puts += 1
      const body = (await request.json()) as { lat: number; lon: number; radius_km: number }
      bodies.push(body)
      if (puts === 1) {
        return HttpResponse.json({ detail: 'Сервер недоступен' }, { status: 500 })
      }
      return HttpResponse.json({ enabled: true, ...body })
    }),
  )

  render(
    <TestProviders>
      <ToggleHarness />
    </TestProviders>,
  )

  const toggle = switchControl()
  await vi.waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
  await vi.waitFor(() => expect(toggle).toBeEnabled())

  await userEvent.click(screen.getByRole('button', { name: 'move' }))
  const alert = await screen.findByRole('alert')
  expect(alert).toHaveTextContent('Не удалось обновить область автопоиска')
  await vi.waitFor(() => expect(puts).toBe(1))
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(puts).toBe(1)

  // The failed target is preserved and retried exactly as it was requested.
  await userEvent.click(
    screen.getByRole('button', { name: 'Повторить обновление области' }),
  )
  await vi.waitFor(() => expect(puts).toBe(2))
  expect(bodies.at(-1)).toEqual({ lat: 56.1, lon: 38.2, radius_km: 10 })
  await vi.waitFor(() =>
    expect(
      screen.queryByText('Не удалось обновить область автопоиска'),
    ).not.toBeInTheDocument(),
  )

  // A later change still syncs normally after a recovered failure.
  await userEvent.click(screen.getByRole('button', { name: 'widen' }))
  await vi.waitFor(() => expect(puts).toBe(3))
  expect(bodies.at(-1)).toEqual({ lat: 56.1, lon: 38.2, radius_km: 25 })
})

test('unconfigured push shows an error and makes no PUT', async () => {
  let puts = 0
  server.use(
    http.get(AUTO_SEARCH_URL, () => HttpResponse.json(null)),
    http.put(AUTO_SEARCH_URL, () => {
      puts += 1
      return HttpResponse.json({ enabled: true, lat: POINT.lat, lon: POINT.lon, radius_km: 10 })
    }),
  )
  vi.mocked(enablePushSubscription).mockResolvedValue('unconfigured')

  renderToggle()
  const toggle = switchControl()
  await vi.waitFor(() => expect(toggle).toBeEnabled())
  await userEvent.click(toggle)

  expect(await screen.findByText('Уведомления не настроены')).toBeInTheDocument()
  expect(puts).toBe(0)
  expect(toggle).toHaveAttribute('aria-checked', 'false')
})

test('unsupported push shows an error and makes no PUT', async () => {
  let puts = 0
  server.use(
    http.get(AUTO_SEARCH_URL, () => HttpResponse.json(null)),
    http.put(AUTO_SEARCH_URL, () => {
      puts += 1
      return HttpResponse.json({ enabled: true, lat: POINT.lat, lon: POINT.lon, radius_km: 10 })
    }),
  )
  vi.mocked(enablePushSubscription).mockResolvedValue('unsupported')

  renderToggle()
  const toggle = switchControl()
  await vi.waitFor(() => expect(toggle).toBeEnabled())
  await userEvent.click(toggle)

  expect(
    await screen.findByText('Браузер не поддерживает уведомления'),
  ).toBeInTheDocument()
  expect(puts).toBe(0)
  expect(toggle).toHaveAttribute('aria-checked', 'false')
})

test('a failed PUT after push shows an error and keeps the switch off', async () => {
  let puts = 0
  server.use(
    http.get(AUTO_SEARCH_URL, () => HttpResponse.json(null)),
    http.put(AUTO_SEARCH_URL, () => {
      puts += 1
      return HttpResponse.json({ detail: 'Сервер недоступен' }, { status: 500 })
    }),
  )
  vi.mocked(enablePushSubscription).mockResolvedValue('subscribed')

  renderToggle()
  const toggle = switchControl()
  await vi.waitFor(() => expect(toggle).toBeEnabled())
  await userEvent.click(toggle)

  expect(await screen.findByText('Сервер недоступен')).toBeInTheDocument()
  expect(puts).toBe(1)
  expect(toggle).toHaveAttribute('aria-checked', 'false')
})

test('a failed DELETE shows an error and keeps the switch on', async () => {
  server.use(
    http.get(AUTO_SEARCH_URL, () =>
      HttpResponse.json({ enabled: true, lat: POINT.lat, lon: POINT.lon, radius_km: 10 }),
    ),
    http.delete(AUTO_SEARCH_URL, () =>
      HttpResponse.json({ detail: 'Сервер недоступен' }, { status: 500 }),
    ),
  )

  renderToggle()
  const toggle = switchControl()
  await vi.waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
  await vi.waitFor(() => expect(toggle).toBeEnabled())
  await userEvent.click(toggle)

  expect(await screen.findByText('Сервер недоступен')).toBeInTheDocument()
  expect(toggle).toHaveAttribute('aria-checked', 'true')
})
