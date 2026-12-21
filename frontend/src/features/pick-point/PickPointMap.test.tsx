import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { mapApi, resetMapApi } from '@/test/mapMocks'
import { PickPointMap } from './PickPointMap'

vi.mock('react-leaflet', () => import('@/test/mapMocks'))
vi.mock('@/widgets/map/MarkerClusterGroup', () => import('@/test/mapMocks'))

beforeEach(() => {
  resetMapApi()
})

afterEach(() => {
  localStorage.clear()
  Reflect.deleteProperty(navigator, 'geolocation')
})

test('clicking the map calls onPick with the coordinates', () => {
  const onPick = vi.fn()
  render(<PickPointMap point={null} onPick={onPick} />)

  act(() => {
    mapApi.click?.({ latlng: { lat: 55.7, lng: 37.6 } })
  })

  expect(onPick).toHaveBeenCalledWith({ lat: 55.7, lon: 37.6 })
})

test('coordinates typed on a keyboard set the point and validate the range', async () => {
  const onPick = vi.fn()
  render(<PickPointMap point={{ lat: 55.75, lon: 37.61 }} onPick={onPick} />)

  const latInput = screen.getByLabelText('Широта')
  const lonInput = screen.getByLabelText('Долгота')

  await userEvent.clear(latInput)
  await userEvent.type(latInput, '100')
  await userEvent.click(screen.getByRole('button', { name: 'Применить координаты' }))

  expect(await screen.findByRole('alert')).toHaveTextContent('Широта должна быть от −90 до 90')
  expect(latInput).toHaveAttribute('aria-invalid', 'true')
  expect(onPick).not.toHaveBeenCalled()

  await userEvent.clear(latInput)
  await userEvent.type(latInput, '59,93')
  await userEvent.clear(lonInput)
  await userEvent.type(lonInput, '30,33')
  await userEvent.click(screen.getByRole('button', { name: 'Применить координаты' }))

  expect(onPick).toHaveBeenCalledWith({ lat: 59.93, lon: 30.33 })
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('non-numeric coordinates are rejected with an accessible message', async () => {
  const onPick = vi.fn()
  render(<PickPointMap point={null} onPick={onPick} />)

  await userEvent.type(screen.getByLabelText('Широта'), 'север')
  await userEvent.type(screen.getByLabelText('Долгота'), '37')
  await userEvent.click(screen.getByRole('button', { name: 'Применить координаты' }))

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Введите широту и долготу числами',
  )
  expect(onPick).not.toHaveBeenCalled()
})

test('the location button is busy while asking and reports a denial', async () => {
  let onError: PositionErrorCallback | undefined
  const getCurrentPosition = vi.fn(
    (_success: PositionCallback, error?: PositionErrorCallback | null) => {
      onError = error ?? undefined
    },
  )
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { getCurrentPosition },
  })
  const onPick = vi.fn()
  render(<PickPointMap point={null} onPick={onPick} />)

  const button = screen.getByRole('button', { name: 'Моё местоположение' })
  await userEvent.click(button)

  expect(button).toBeDisabled()
  expect(button).toHaveAttribute('aria-busy', 'true')

  act(() => {
    onError?.({
      code: 1,
      message: 'denied',
      PERMISSION_DENIED: 1,
      POSITION_UNAVAILABLE: 2,
      TIMEOUT: 3,
    } as GeolocationPositionError)
  })

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Не удалось определить местоположение',
  )
  expect(button).toBeEnabled()
  expect(onPick).not.toHaveBeenCalled()
})

test('the location button picks the browser position', async () => {
  const getCurrentPosition = vi.fn((success: PositionCallback) => {
    success({
      coords: {
        latitude: 50,
        longitude: 30,
        accuracy: 5,
        altitude: null,
        altitudeAccuracy: null,
        heading: null,
        speed: null,
      },
      timestamp: Date.now(),
    } as unknown as GeolocationPosition)
  })
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { getCurrentPosition },
  })
  const onPick = vi.fn()
  render(<PickPointMap point={null} onPick={onPick} />)

  await userEvent.click(screen.getByRole('button', { name: 'Моё местоположение' }))

  expect(onPick).toHaveBeenCalledWith({ lat: 50, lon: 30 })
})
