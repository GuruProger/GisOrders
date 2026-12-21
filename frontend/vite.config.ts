import path from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: false,
      // `push-sw.js` is a custom service worker (Web Push support) served from
      // /public/push-sw.js and registered manually in
      // src/features/notifications/push.ts.
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest: {
        id: '/',
        name: 'GisOrders — заказы и работы рядом',
        short_name: 'GisOrders',
        description: 'Заказы на работы с деревьями рядом с вами и отклики исполнителей.',
        lang: 'ru',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#F7F9F5',
        theme_color: '#2F6B45',
        categories: ['business', 'productivity'],
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
    }),
  ],
  resolve: { alias: { '@': path.resolve(__dirname, './src') } },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://127.0.0.1:8000', ws: true },
      '/media': 'http://127.0.0.1:8000',
    },
  },
  build: {
    chunkSizeWarningLimit: 400,
    rollupOptions: {
      output: {
        manualChunks: (moduleId) => {
          if (
            moduleId.includes('node_modules/react') ||
            moduleId.includes('node_modules/react-dom') ||
            moduleId.includes('node_modules/react-router')
          ) {
            return 'vendor-react'
          }
          if (
            moduleId.includes('node_modules/leaflet') ||
            moduleId.includes('node_modules/@react-leaflet') ||
            moduleId.includes('node_modules/react-leaflet') ||
            moduleId.includes('node_modules/leaflet.markercluster')
          ) {
            return 'vendor-map'
          }
          if (moduleId.includes('node_modules/@tanstack/react-query')) {
            return 'vendor-query'
          }
          return undefined
        },
      },
    },
  },
})
