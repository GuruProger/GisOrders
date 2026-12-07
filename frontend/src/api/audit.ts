import { apiRequest } from './client'
import type { AdminAuditEntry, AdminAuditFilters, AdminAuditResponse } from './types'

function dayStart(value: string): string {
  return value.includes('T') ? value : `${value}T00:00:00Z`
}

function dayEnd(value: string): string {
  return value.includes('T') ? value : `${value}T23:59:59Z`
}

/** A page of the append-only admin audit log (administrators only). */
export async function fetchAuditLog(
  filters: AdminAuditFilters = {},
): Promise<AdminAuditResponse> {
  const params = new URLSearchParams()
  if (filters.page !== undefined) params.set('page', String(filters.page))
  if (filters.per_page !== undefined) params.set('per_page', String(filters.per_page))
  if (filters.action) params.set('action', filters.action)
  if (filters.actor_id !== undefined) params.set('actor_id', String(filters.actor_id))
  if (filters.target_type) params.set('target_type', filters.target_type)
  if (filters.target_id !== undefined) params.set('target_id', String(filters.target_id))
  if (filters.date_from) params.set('date_from', dayStart(filters.date_from))
  if (filters.date_to) params.set('date_to', dayEnd(filters.date_to))
  if (filters.sort_order) params.set('sort_order', filters.sort_order)

  const query = params.toString() ? `?${params.toString()}` : ''
  const { data, total } = await apiRequest<AdminAuditEntry[] | AdminAuditResponse>(
    `/admin/audit${query}`,
  )

  // The backend returns `{ entries, total }`; tolerate a bare array from
  // older deployments, mirroring the users list client.
  if (Array.isArray(data)) {
    return { entries: data, total: total ?? data.length }
  }

  const entries = data.entries ?? []
  return { entries, total: data.total ?? total ?? entries.length }
}
