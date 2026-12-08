export type OrderStatus = 'open' | 'assigned' | 'completed' | 'closed'

export type ProposalStatus = 'pending' | 'accepted' | 'rejected'

export type SortField = 'created_at' | 'deadline' | 'min_price'

export type SortOrder = 'asc' | 'desc'

export interface Order {
  id: number
  title: string
  description: string
  min_price: number | null
  max_price: number | null
  deadline: string
  address: string
  tree_type: string
  tree_height: number
  tree_diameter: number
  photos: string[] | null
  status: OrderStatus
  created_at: string
  closed_at: string | null
  executor_confirmed_at: string | null
  cancellation_reason: string | null
  customer_id: number
  accepted_proposal_id: number | null
  lat: number
  lon: number
  proposals_count: number
}

export interface Proposal {
  id: number
  proposed_price: number
  message: string | null
  created_at: string
  order_id: number
  executor_id: number
  status: ProposalStatus
  order?: Order
}

export interface Chat {
  id: number
  order_id: number
  customer_id: number
  executor_id: number
  proposal_id: number | null
  is_active: boolean
  created_at: string
  updated_at: string
  last_message: string | null
  unread_count: number
  messages?: Message[]
}

export interface Message {
  id: number
  chat_id: number
  sender_id: number
  text: string
  is_read: boolean
  created_at: string
}

export interface User {
  id: number
  email: string
  username: string
  phone_number: string | null
  is_admin: boolean
  is_active: boolean
}

export interface TokenPair {
  access_token: string
  /** Present only for API clients that ask for body delivery explicitly. */
  refresh_token?: string
  token_type: string
  user: User
}

export interface AdminStatsUsers {
  total: number
  active: number
  blocked: number
  admins: number
}

export interface AdminStatsOrders {
  total: number
  open: number
  assigned: number
  completed: number
  closed: number
}

export interface AdminStatsProposals {
  total: number
  pending: number
  accepted: number
  rejected: number
}

export interface AdminStatsChats {
  total: number
  active: number
  inactive: number
}

export interface AdminStatsMessages {
  total: number
  unread: number
}

export interface AdminStatsOrderDay {
  /** Calendar day in UTC, `YYYY-MM-DD`. */
  date: string
  created: number
}

/** Aggregate counts rendered by the admin dashboard. */
export interface AdminStats {
  users: AdminStatsUsers
  orders: AdminStatsOrders
  orders_daily: AdminStatsOrderDay[]
  proposals: AdminStatsProposals
  chats: AdminStatsChats
  messages: AdminStatsMessages
}

/** One append-only admin audit entry as returned by `GET /admin/audit`. */
export interface AdminAuditEntry {
  id: number
  actor_id: number | null
  actor_username: string
  action: string
  target_type: string
  target_id: number | null
  target_label: string | null
  changes: Record<string, unknown> | null
  request_id: string | null
  created_at: string
}

/** Filters accepted by the admin audit list endpoint. */
export interface AdminAuditFilters {
  page?: number
  per_page?: number
  action?: string
  actor_id?: number
  target_type?: string
  target_id?: number
  /** `YYYY-MM-DD` or a full ISO timestamp; date-only values start the day. */
  date_from?: string
  /** `YYYY-MM-DD` or a full ISO timestamp; date-only values end the day. */
  date_to?: string
  sort_order?: SortOrder
}

/** A page of audit entries; `total` is mirrored by `X-Total-Count`. */
export interface AdminAuditResponse {
  entries: AdminAuditEntry[]
  total: number
}

/**
 * UI filter state of the feed, stored in the address bar. The API uses
 * snake_case names and a different subset of fields; `api/orders.ts` maps
 * between the two.
 */
export interface FeedFilters {
  q: string
  radiusKm: number
  minPrice?: number | null
  maxPrice?: number | null
  treeType?: string | null
  maxHeight?: number | null
  sortBy: SortField
  sortOrder: SortOrder
  lat: number
  lon: number
}
