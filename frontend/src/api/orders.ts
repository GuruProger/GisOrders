import type { FeedFilters, Order, OrderStatus, SortField, SortOrder } from './types'
import { apiRequest } from './client'

export const FEED_PAGE_SIZE = 20

/** Payload shared by order creation and editing; the backend names are snake_case. */
export interface OrderInput {
  title: string
  description: string
  min_price: number | null
  max_price: number | null
  deadline: string
  address: string
  tree_type: string
  tree_height: number
  tree_diameter: number
  photos: string[]
  lat: number
  lon: number
}

/**
 * Maps the UI filter model onto the backend parameter names. The address bar
 * uses short keys and never carries the point; the API needs both.
 */
function toApiParams(filters: FeedFilters): URLSearchParams {
  const params = new URLSearchParams()

  params.set('user_lat', String(filters.lat))
  params.set('user_lon', String(filters.lon))
  params.set('radius_km', String(filters.radiusKm))

  const search = filters.q.trim()
  if (search !== '') params.set('search', search)
  if (filters.minPrice !== null && filters.minPrice !== undefined) {
    params.set('min_price', String(filters.minPrice))
  }
  if (filters.maxPrice !== null && filters.maxPrice !== undefined) {
    params.set('max_price', String(filters.maxPrice))
  }
  if (filters.treeType) params.set('tree_type', filters.treeType)
  if (filters.maxHeight !== null && filters.maxHeight !== undefined) {
    params.set('max_height', String(filters.maxHeight))
  }

  params.set('sort_by', filters.sortBy)
  params.set('sort_order', filters.sortOrder)

  return params
}

/** One page of orders around the user's point; `total` comes from `X-Total-Count`. */
export async function fetchAvailableOrders(
  filters: FeedFilters,
  page: number,
): Promise<{ orders: Order[]; total: number | null }> {
  const params = toApiParams(filters)
  params.set('page', String(page))
  params.set('per_page', String(FEED_PAGE_SIZE))

  const { data, total } = await apiRequest<Order[]>(`/orders/available?${params.toString()}`)
  return { orders: data, total }
}

/** Orders owned by the current user, optionally filtered by status. */
export async function fetchMyOrders(status?: OrderStatus): Promise<Order[]> {
  const query = status ? `?order_status=${encodeURIComponent(status)}` : ''
  const { data } = await apiRequest<Order[]>(`/orders/my${query}`)
  return data
}

/** Filters for the admin orders list. */
export interface AdminOrderFilters {
  page?: number
  per_page?: number
  status?: OrderStatus
  customer_id?: number
  tree_type?: string
  search?: string
  sort_by?: SortField
  sort_order?: SortOrder
}

/** Page of orders returned by the admin list endpoint. */
export interface AdminOrdersResponse {
  orders: Order[]
  total: number
}

/**
 * All orders for the admin panel (administrators only). The backend may answer
 * with a `{ orders, total }` body or a bare array plus `X-Total-Count`; both
 * shapes are accepted so the frontend tolerates either deployment.
 */
export async function fetchAdminOrders(
  filters: AdminOrderFilters = {},
): Promise<AdminOrdersResponse> {
  const params = new URLSearchParams()
  if (filters.page !== undefined) params.set('page', String(filters.page))
  if (filters.per_page !== undefined) params.set('per_page', String(filters.per_page))
  if (filters.status) params.set('status', filters.status)
  if (filters.customer_id !== undefined) {
    params.set('customer_id', String(filters.customer_id))
  }
  if (filters.tree_type) params.set('tree_type', filters.tree_type)
  if (filters.search) params.set('search', filters.search)
  if (filters.sort_by) params.set('sort_by', filters.sort_by)
  if (filters.sort_order) params.set('sort_order', filters.sort_order)

  const query = params.toString() ? `?${params.toString()}` : ''
  const { data, total } = await apiRequest<Order[] | AdminOrdersResponse>(
    `/orders/admin${query}`,
  )

  if (Array.isArray(data)) {
    return { orders: data, total: total ?? data.length }
  }

  const orders = data.orders ?? []
  return { orders, total: total ?? data.total ?? orders.length }
}

export async function fetchOrder(id: number): Promise<Order> {
  const { data } = await apiRequest<Order>(`/orders/${id}`)
  return data
}

export async function createOrder(input: OrderInput): Promise<Order> {
  const { data } = await apiRequest<Order>('/orders/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  return data
}

/**
 * Updates an open order the current user owns. Every field is optional, but
 * the backend requires `lat` and `lon` to be sent together.
 */
export async function updateOrder(
  id: number,
  input: Partial<OrderInput>,
): Promise<Order> {
  const { data } = await apiRequest<Order>(`/orders/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  return data
}

/** Closes an order; the owner (or an admin) only. */
export async function closeOrder(
  id: number,
  cancellationReason?: string,
): Promise<void> {
  await apiRequest<Order>(`/orders/${id}/close`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cancellation_reason: cancellationReason ?? null }),
  })
}

/** Executor confirms completion of work on an assigned order. */
export async function confirmOrder(id: number): Promise<void> {
  await apiRequest(`/orders/${id}/confirm`, { method: 'POST' })
}

/** Deletes an order; the backend refuses while an executor is assigned. */
export async function deleteOrder(id: number): Promise<void> {
  await apiRequest<null>(`/orders/${id}`, { method: 'DELETE' })
}
