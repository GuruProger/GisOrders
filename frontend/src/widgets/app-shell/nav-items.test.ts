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

test('the feed root is matched exactly so nested routes do not keep it active', () => {
  const items = navItems(customerMode)
  expect(items.find((i) => i.to === '/')?.end).toBe(true)
  expect(items.filter((i) => i.to !== '/').every((i) => !i.end)).toBe(true)
})

test('admin sees dashboard, users, orders and audit links in a separate section', () => {
  const items = navItems(customerMode, true)
  const paths = items.map((i) => i.to)
  expect(paths).toContain('/admin')
  expect(paths).toContain('/admin/users')
  expect(paths).toContain('/admin/orders')
  expect(paths).toContain('/admin/audit')
  expect(items.find((i) => i.to === '/admin/users')?.label).toBe('Пользователи')
  expect(items.find((i) => i.to === '/admin/orders')?.label).toBe('Заказы')
  expect(items.find((i) => i.to === '/admin/audit')?.label).toBe('Журнал')

  const admin = items.filter((i) => i.section === 'admin')
  expect(admin.map((i) => i.to)).toEqual([
    '/admin',
    '/admin/users',
    '/admin/orders',
    '/admin/audit',
  ])
  expect(items.filter((i) => i.section !== 'admin')).toHaveLength(5)
})

test('admin items use distinct icons and the dashboard is matched exactly', () => {
  const admin = navItems(customerMode, true).filter((i) => i.section === 'admin')
  const icons = admin.map((i) => i.icon)
  expect(new Set(icons).size).toBe(admin.length)
  expect(admin.find((i) => i.to === '/admin')?.end).toBe(true)
  expect(admin.find((i) => i.to === '/admin/users')?.end).toBeUndefined()
})

test('non-admin does not see admin links', () => {
  const items = navItems(customerMode, false)
  const paths = items.map((i) => i.to)
  expect(paths).not.toContain('/admin')
  expect(paths).not.toContain('/admin/users')
  expect(paths).not.toContain('/admin/orders')
  expect(paths).not.toContain('/admin/audit')
})
