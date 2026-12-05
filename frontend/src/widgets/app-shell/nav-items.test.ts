import { expect, test } from 'vitest'
import { navItems } from './nav-items'
import type { RoleMode } from '@/features/switch-role/model'

const customerMode: RoleMode = 'customer'
const executorMode: RoleMode = 'executor'

test('customer without admin flag sees only the five primary items', () => {
  const items = navItems(customerMode)
  expect(items).toHaveLength(5)
  expect(items.map((i) => i.to)).toEqual([
    '/',
    '/my/orders',
    '/my/proposals',
    '/chats',
    '/profile',
  ])
})

test('executor without admin flag sees only the five primary items', () => {
  const items = navItems(executorMode)
  expect(items).toHaveLength(5)
})

test('admin sees user and order management links appended', () => {
  const items = navItems(customerMode, true)
  const paths = items.map((i) => i.to)
  expect(paths).toContain('/admin/users')
  expect(paths).toContain('/admin/orders')
  expect(items.find((i) => i.to === '/admin/users')?.label).toBe('Пользователи')
  expect(items.find((i) => i.to === '/admin/orders')?.label).toBe('Заказы')
  expect(items.find((i) => i.to === '/admin/users')?.icon).toBe('shield')
  expect(items.find((i) => i.to === '/admin/orders')?.icon).toBe('shield')
})

test('non-admin does not see admin links', () => {
  const items = navItems(customerMode, false)
  const paths = items.map((i) => i.to)
  expect(paths).not.toContain('/admin/users')
  expect(paths).not.toContain('/admin/orders')
})
