export const API_BASE_URL: string = import.meta.env.VITE_API_BASE_URL ?? '/api/v1';

/**
 * VAPID public key for Web Push subscription. Must be set via
 * `VITE_VAPID_PUBLIC_KEY` environment variable (base64url-encoded).
 * Without it, push subscription is unavailable.
 */
export const VAPID_PUBLIC_KEY: string | null =
  import.meta.env.VITE_VAPID_PUBLIC_KEY ?? null;
