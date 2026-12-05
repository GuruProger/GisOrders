import { apiRequest } from './client'
import type { AdminStats } from './types'

/** Aggregate platform counters for the admin dashboard (administrators only). */
export async function fetchAdminStats(): Promise<AdminStats> {
  const { data } = await apiRequest<AdminStats>('/admin/stats')
  return data
}
