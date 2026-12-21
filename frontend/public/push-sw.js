// GisOrders custom service worker.
//
// Handles Web Push events: displays notifications when a push arrives and
// focuses (or opens) the app on notification click.
//
// This file is served as-is from /push-sw.js and registered manually by the app
// (see src/features/notifications/push.ts). vite-plugin-pwa is configured with
// injectRegister: false so it does not register its own SW.

function parsePushPayload(event) {
  if (!event.data) return {}
  try {
    const parsed = event.data.json()
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    try {
      const text = event.data.text()
      return text ? { body: text } : {}
    } catch {
      return {}
    }
  }
}

self.addEventListener('push', (event) => {
  const data = parsePushPayload(event)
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
  const rawUrl = event.notification.data?.url || '/'
  const targetUrl = new URL(rawUrl, self.location.origin)

  // A cross-origin target is always opened in a new window: navigating an app
  // client to an absolute foreign URL would leave the installed app.
  if (targetUrl.origin !== self.location.origin) {
    event.waitUntil(self.clients.openWindow(targetUrl.href))
    return
  }

  const targetPath = `${targetUrl.pathname}${targetUrl.search}${targetUrl.hash}`
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        let clientUrl
        try {
          clientUrl = new URL(client.url)
        } catch {
          continue
        }
        if (clientUrl.origin !== self.location.origin) continue
        return Promise.resolve(client.focus()).then(() => {
          if (typeof client.navigate === 'function') {
            return client.navigate(targetPath)
          }
          return client
        })
      }
      return self.clients.openWindow(targetPath)
    }),
  )
})

// ---------------------------------------------------------------------------
// Offline shell. The same worker stays the single registered service worker,
// so push handlers above and the offline fallback below share one lifecycle.
// ---------------------------------------------------------------------------

const SHELL_CACHE = 'gisorders-shell-v1'
const OFFLINE_URL = '/offline.html'
const STATIC_ASSET = /\.(?:js|css|png|svg|webp|jpe?g|ico|woff2?)$/

self.addEventListener('install', (event) => {
  if (!self.caches) return
  event.waitUntil(
    self.caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll([OFFLINE_URL]))
      .then(() => {
        if (typeof self.skipWaiting === 'function') return self.skipWaiting()
        return undefined
      })
      .catch(() => undefined),
  )
})

self.addEventListener('activate', (event) => {
  if (self.clients && typeof self.clients.claim === 'function') {
    event.waitUntil(self.clients.claim().catch(() => undefined))
  }
})

function offlineResponse() {
  return new Response(
    '<!doctype html><html lang="ru"><meta charset="utf-8"><title>Нет подключения — GisOrders</title><body><h1>Нет подключения к интернету</h1><p>Проверьте подключение и повторите попытку.</p></body></html>',
    {
      status: 503,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    },
  )
}

function cachedOfflinePage() {
  if (!self.caches) return Promise.resolve(undefined)
  return self.caches
    .match(OFFLINE_URL)
    .then((cached) => cached || undefined)
    .catch(() => undefined)
}

function isApiOrUpload(url) {
  return (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/media/') ||
    url.pathname.startsWith('/ws')
  )
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (!request || request.method !== 'GET') return

  let url
  try {
    url = new URL(request.url)
  } catch {
    return
  }
  if (url.origin !== self.location.origin) return
  if (isApiOrUpload(url)) return

  // Navigations: network first, cached offline page when the network is down.
  if (request.mode === 'navigate') {
    event.respondWith(
      self.fetch(request).catch(() =>
        cachedOfflinePage().then((cached) => cached || offlineResponse()),
      ),
    )
    return
  }

  // Static assets: serve from cache when present, refresh in the background.
  if (!STATIC_ASSET.test(url.pathname) || !self.caches) return
  event.respondWith(
    self.caches.match(request).then((cached) => {
      const network = self
        .fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone()
            self.caches
              .open(SHELL_CACHE)
              .then((cache) => cache.put(request, copy))
              .catch(() => undefined)
          }
          return response
        })
        .catch(() => cached)

      return cached || network
    }),
  )
})
