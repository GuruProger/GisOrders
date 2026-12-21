import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { TestProviders } from '@/test/providers'
import { DEFAULT_FILTERS } from './model'
import { FiltersSheet } from './FiltersSheet'

function stubGeolocation(getCurrentPosition: Geolocation['getCurrentPosition']): void {
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { getCurrentPosition },
  })
}

afterEach(() => {
  Reflect.deleteProperty(navigator, 'geolocation')
})

test('shows result count on apply button and returns new radius', async () => {
  const onApply = vi.fn()
  render(
    <FiltersSheet
      open
      value={{ ...DEFAULT_FILTERS, lat: 1, lon: 2 }}
      total={12}
      onApply={onApply}
      onClose={vi.fn()}
    />,
    { wrapper: TestProviders },
  )

  await userEvent.click(screen.getByRole('radio', { name: '25 км' }))
  await userEvent.click(screen.getByRole('button', { name: 'Показать 12' }))

  expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ radiusKm: 25 }))
})

test('reset returns defaults but keeps the point', async () => {
  const onApply = vi.fn()
  render(
    <FiltersSheet
      open
      value={{ ...DEFAULT_FILTERS, radiusKm: 50, lat: 1, lon: 2 }}
      total={3}
      onApply={onApply}
      onClose={vi.fn()}
    />,
    { wrapper: TestProviders },
  )

  await userEvent.click(screen.getByRole('button', { name: 'Сбросить' }))

  expect(onApply).toHaveBeenCalledWith(
    expect.objectContaining({ radiusKm: 10, lat: 1, lon: 2 }),
  )
})

test('closes on escape and returns focus to the trigger', async () => {
  const onClose = vi.fn()

  function Harness() {
    const [open, setOpen] = useState(false)
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Открыть
        </button>
        <FiltersSheet
          open={open}
          value={{ ...DEFAULT_FILTERS, lat: 1, lon: 2 }}
          total={null}
          onApply={vi.fn()}
          onClose={() => {
            setOpen(false)
            onClose()
          }}
        />
      </>
    )
  }

  render(<Harness />, { wrapper: TestProviders })

  const trigger = screen.getByRole('button', { name: 'Открыть' })
  trigger.focus()
  await userEvent.click(trigger)

  expect(screen.getByRole('dialog', { name: 'Фильтры' })).toBeInTheDocument()
  expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement)

  await userEvent.keyboard('{Escape}')

  expect(onClose).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(trigger).toHaveFocus()
})

test('radiogroups use roving tabindex and arrow/Home/End navigation', async () => {
  const onApply = vi.fn()
  render(
    <FiltersSheet
      open
      value={{ ...DEFAULT_FILTERS, lat: 1, lon: 2 }}
      total={5}
      onApply={onApply}
      onClose={vi.fn()}
    />,
    { wrapper: TestProviders },
  )

  const radiusGroup = screen.getByRole('radiogroup', { name: 'Радиус поиска' })
  const ten = within(radiusGroup).getByRole('radio', { name: '10 км' })
  expect(ten).toHaveAttribute('aria-checked', 'true')
  expect(ten).toHaveAttribute('tabindex', '0')
  expect(within(radiusGroup).getByRole('radio', { name: '25 км' })).toHaveAttribute(
    'tabindex',
    '-1',
  )

  ten.focus()
  await userEvent.keyboard('{ArrowRight}')
  const twentyFive = within(radiusGroup).getByRole('radio', { name: '25 км' })
  expect(twentyFive).toHaveAttribute('aria-checked', 'true')
  expect(twentyFive).toHaveFocus()
  expect(twentyFive).toHaveAttribute('tabindex', '0')
  expect(ten).toHaveAttribute('tabindex', '-1')

  await userEvent.keyboard('{End}')
  const fifty = within(radiusGroup).getByRole('radio', { name: '50 км' })
  expect(fifty).toHaveAttribute('aria-checked', 'true')
  expect(fifty).toHaveFocus()

  await userEvent.keyboard('{ArrowRight}')
  const one = within(radiusGroup).getByRole('radio', { name: '1 км' })
  expect(one).toHaveAttribute('aria-checked', 'true')
  expect(one).toHaveFocus()

  await userEvent.keyboard('{ArrowLeft}')
  expect(fifty).toHaveAttribute('aria-checked', 'true')
  expect(fifty).toHaveFocus()

  await userEvent.keyboard('{Home}')
  expect(one).toHaveFocus()

  const treeGroup = screen.getByRole('radiogroup', { name: 'Порода' })
  expect(within(treeGroup).getByRole('radio', { name: 'Любая' })).toHaveAttribute(
    'tabindex',
    '0',
  )
  expect(within(treeGroup).getByRole('radio', { name: 'сосна' })).toHaveAttribute(
    'tabindex',
    '-1',
  )

  await userEvent.click(screen.getByRole('button', { name: 'Показать 5' }))
  expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ radiusKm: 1 }))
})

test('geolocation updates the working point that is then applied', async () => {
  stubGeolocation(((success: PositionCallback) => {
    success({
      coords: {
        latitude: 55.7,
        longitude: 37.6,
        accuracy: 5,
        altitude: null,
        altitudeAccuracy: null,
        heading: null,
        speed: null,
      },
      timestamp: Date.now(),
    } as unknown as GeolocationPosition)
  }) as unknown as Geolocation['getCurrentPosition'])

  const onApply = vi.fn()
  render(
    <FiltersSheet
      open
      value={{ ...DEFAULT_FILTERS, lat: 1, lon: 2 }}
      total={7}
      onApply={onApply}
      onClose={vi.fn()}
    />,
    { wrapper: TestProviders },
  )

  await userEvent.click(screen.getByRole('button', { name: 'Моё местоположение' }))

  expect(await screen.findByText('Точка обновлена')).toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: 'Показать 7' }))

  expect(onApply).toHaveBeenCalledWith(
    expect.objectContaining({ lat: 55.7, lon: 37.6 }),
  )
})

test('shows an error when geolocation fails', async () => {
  stubGeolocation(((
    _success: PositionCallback,
    error: PositionErrorCallback,
  ) => {
    error({
      code: 1,
      message: 'denied',
      PERMISSION_DENIED: 1,
      POSITION_UNAVAILABLE: 2,
      TIMEOUT: 3,
    })
  }) as unknown as Geolocation['getCurrentPosition'])

  render(
    <FiltersSheet
      open
      value={{ ...DEFAULT_FILTERS, lat: 1, lon: 2 }}
      total={7}
      onApply={vi.fn()}
      onClose={vi.fn()}
    />,
    { wrapper: TestProviders },
  )

  await userEvent.click(screen.getByRole('button', { name: 'Моё местоположение' }))

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Не удалось определить местоположение',
  )
})
