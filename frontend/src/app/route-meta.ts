/**
 * Centralised route metadata for routes that do not manage their own tab
 * title (the feed, map, admin section and the 404 screen). Feature pages such
 * as orders, chat, profile and my-* keep their own `useDocumentTitle` calls
 * because their titles depend on loaded data.
 */
const EXACT_TITLES: Record<string, string> = {
  '/': 'Заказы рядом — GisOrders',
  '/map': 'Карта — GisOrders',
  '/admin': 'Дашборд — GisOrders',
  '/admin/users': 'Пользователи админ-панели — GisOrders',
  '/admin/orders': 'Заказы админ-панели — GisOrders',
  '/admin/audit': 'Журнал действий — GisOrders',
}

/** Routes whose pages set `document.title` themselves. */
const SELF_TITLED = /^\/(?:orders|chats|my|profile)(?:\/|$)/

/**
 * Returns the document title for a pathname, or `null` when the page owns its
 * title. Unknown paths resolve to the not-found title.
 */
export function routeTitleFor(pathname: string): string | null {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  const exact = EXACT_TITLES[normalized]
  if (exact) return exact
  if (SELF_TITLED.test(normalized)) return null
  return 'Страница не найдена — GisOrders'
}
