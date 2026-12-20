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
