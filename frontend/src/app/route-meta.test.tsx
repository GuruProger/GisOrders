import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { RouteTitle } from './RouteTitle'
import { routeTitleFor } from './route-meta'

afterEach(() => {
  cleanup()
  document.title = ''
})

test('maps shell routes that do not manage their own title', () => {
  expect(routeTitleFor('/')).toBe('Заказы рядом — GisOrders')
  expect(routeTitleFor('/map')).toBe('Карта — GisOrders')
  expect(routeTitleFor('/admin')).toBe('Дашборд — GisOrders')
  expect(routeTitleFor('/admin/users')).toBe('Пользователи админ-панели — GisOrders')
  expect(routeTitleFor('/admin/orders')).toBe('Заказы админ-панели — GisOrders')
  expect(routeTitleFor('/admin/audit')).toBe('Журнал действий — GisOrders')
  expect(routeTitleFor('/map/')).toBe('Карта — GisOrders')
})

test('leaves data-driven pages to set their own title', () => {
  expect(routeTitleFor('/orders/42')).toBeNull()
  expect(routeTitleFor('/orders/new')).toBeNull()
  expect(routeTitleFor('/chats/7')).toBeNull()
  expect(routeTitleFor('/my/orders')).toBeNull()
  expect(routeTitleFor('/profile')).toBeNull()
})

test('unknown paths resolve to the not-found title', () => {
  expect(routeTitleFor('/nope')).toBe('Страница не найдена — GisOrders')
  expect(routeTitleFor('/admin/unknown')).toBe('Страница не найдена — GisOrders')
})

test('RouteTitle sets the tab title for auth screens and restores it on unmount', () => {
  document.title = 'GisOrders'
  const { unmount } = render(
    <RouteTitle title="Вход — GisOrders">
      <p>Форма входа</p>
    </RouteTitle>,
  )

  expect(screen.getByText('Форма входа')).toBeInTheDocument()
  expect(document.title).toBe('Вход — GisOrders')

  unmount()
  expect(document.title).toBe('GisOrders')
})
