import { apiRequest } from './client'
import type { User } from './types'

const JSON_HEADERS = { 'Content-Type': 'application/json' }

/** Public profile returned for users other than yourself or an admin. */
export interface PublicUser {
  id: number
  username: string
}

/** Other users' public profiles expose only the id and username. */
export async function fetchUser(id: number): Promise<PublicUser> {
  const { data } = await apiRequest<PublicUser>(`/users/${id}`)
  return data
}

/** Filters for the admin users list. */
export interface UserListFilters {
  page?: number
  per_page?: number
  search?: string
  is_active?: boolean
  is_admin?: boolean
}

/** A page of users returned by the admin list endpoint. */
export interface UserListResponse {
  users: User[]
  total: number
}

/** All users for the admin panel (administrators only). */
export async function fetchUsers(filters: UserListFilters = {}): Promise<UserListResponse> {
  const params = new URLSearchParams()
  if (filters.page !== undefined) params.set('page', String(filters.page))
  if (filters.per_page !== undefined) params.set('per_page', String(filters.per_page))
  if (filters.search !== undefined) params.set('search', filters.search)
  if (filters.is_active !== undefined) params.set('is_active', String(filters.is_active))
  if (filters.is_admin !== undefined) params.set('is_admin', String(filters.is_admin))

  const query = params.toString() ? `?${params.toString()}` : ''
  const { data, total } = await apiRequest<User[] | UserListResponse>(`/users/${query}`)

  // The backend returns `{ users, total }`; tolerate a bare array from older
  // deployments so the admin table never receives a non-array `users` value.
  if (Array.isArray(data)) {
    return { users: data, total: total ?? data.length }
  }

  const users = data.users ?? []
  return { users, total: data.total ?? total ?? users.length }
}

/** Partial user update payload for the admin PATCH endpoint. */
export interface UserAdminUpdate {
  email?: string
  username?: string
  phone_number?: string | null
  is_admin?: boolean
  is_active?: boolean
}

/** Updates a user as an admin (administrators only). */
export async function updateUser(id: number, data: UserAdminUpdate): Promise<User> {
  const { data: user } = await apiRequest<User>(`/users/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })
  return user
}

/** Blocks a user (administrators only). */
export async function blockUser(id: number): Promise<User> {
  const { data } = await apiRequest<User>(`/users/${id}/block`, { method: 'POST' })
  return data
}

/** Unblocks a user (administrators only). */
export async function unblockUser(id: number): Promise<User> {
  const { data } = await apiRequest<User>(`/users/${id}/unblock`, { method: 'POST' })
  return data
}

/** Deletes a user (administrators only). */
export async function deleteUser(id: number): Promise<void> {
  await apiRequest<null>(`/users/${id}`, { method: 'DELETE' })
}

/** Active auto-search area of the current executor, or `null` when disabled. */
export interface AutoSearch {
  enabled: boolean
  lat: number
  lon: number
  radius_km: number
}

/** Payload used to enable or move the current user's auto-search. */
export interface AutoSearchInput {
  lat: number
  lon: number
  radius_km: number
}

/** `GET /users/me/auto-search` — `null` means auto-search is disabled. */
export async function fetchAutoSearch(): Promise<AutoSearch | null> {
  const { data } = await apiRequest<AutoSearch | null>('/users/me/auto-search')
  return data
}

/** `PUT /users/me/auto-search` — enables or updates the auto-search area. */
export async function saveAutoSearch(input: AutoSearchInput): Promise<AutoSearch> {
  const { data } = await apiRequest<AutoSearch>('/users/me/auto-search', {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  })
  return data
}

/** `DELETE /users/me/auto-search` — disables auto-search (push stays on). */
export async function deleteAutoSearch(): Promise<void> {
  await apiRequest<null>('/users/me/auto-search', { method: 'DELETE' })
}
