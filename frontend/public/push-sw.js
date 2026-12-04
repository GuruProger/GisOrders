// GisOrders custom service worker.
//
// Handles Web Push events: displays notifications when a push arrives and
// focuses (or opens) the app on notification click.
//
// This file is served as-is from /sw.js and registered manually by the app
// (see src/app/providers.tsx). vite-plugin-pwa is configured with
// injectRegister: false so it does not register its own SW.

const CACHE_NAME = 'gisorders-v1'

const ASSETS_TO_CACHE = [
  '/',
  '/favicon.svg',
  '/icon-192.png',
  '/icon-512.png',
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS_TO_CACHE)),
  )
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((names) =>
      Promise.all(
        names.filter((name) => name !== CACHE_NAME).map((name) => caches.delete(name)),
      ),
    ),
  )
  self.clients.claim()
})

self.addEventListener('push', (event) => {
  const data = event.data ? event.data.json() : {}
  const title = data.title || 'GisOrders'
  const options = {
    body: data.body || '',
    icon: data.icon || '/icon-192.png',
    badge: data.badge || '/icon-192.png',
    tag: data.tag || 'order',
    data: data.data ?? null,
    requireInteraction: data.requireInteraction ?? false,
  }
  event.waitUntil(self.registration.showNotification(title, options))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = event.notification.data?.url || '/'
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      const origin = self.location.origin
      for (const client of clients) {
        if (client.url === origin + url) {
          return client.focus()
        }
      }
      return self.clients.openWindow(url)
    }),
  )
})
