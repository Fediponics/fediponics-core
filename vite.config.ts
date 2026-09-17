import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
// Synced from the private repo's src/core/vite-sse-proxy.mjs (rsync maps
// src/core/ -> src/), so the SSE dev-proxy workaround has a single source.
import { sseProxyPlugin, EXPRESS_TARGET } from './src/vite-sse-proxy.mjs'
// Also synced from src/core/. Resolves `saas_else_core/*` imports in the core
// source. This OSS mirror has only the core layer, so every seam falls back to
// its core default here.
import { saasElseCorePlugin } from './src/vite-saas-resolver.mjs'

export default defineConfig({
  plugins: [
    saasElseCorePlugin({ layers: ['src/client'] }),
    react(),
    sseProxyPlugin(),
    // src/client/lib/useVersionCheck.ts imports the 'virtual:pwa-register/react'
    // module this plugin provides, so it must be configured even in this
    // bare-core template. Generic manifest — replace name/icons for your own
    // deployment; the technical bits (registerType, navigateFallback,
    // runtimeCaching) mirror the private app's config and shouldn't need to
    // change.
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      manifest: {
        name: 'Fediponics Core',
        short_name: 'Fediponics',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#ffffff',
        theme_color: '#4f46e5',
      },
      workbox: {
        // Deliberately disabled (vite-plugin-pwa defaults this to
        // 'index.html'): it would otherwise win over any NetworkFirst
        // navigation rule and silently serve a stale cached shell.
        navigateFallback: undefined,
        runtimeCaching: [
          {
            urlPattern: ({ request }) => request.mode === 'navigate',
            handler: 'NetworkFirst',
            options: {
              cacheName: 'pages',
              networkTimeoutSeconds: 5,
              cacheableResponse: { statuses: [200] },
            },
          },
        ],
      },
    }),
  ],
  root: '.',
  build: {
    outDir: 'dist/client',
  },
  server: {
    port: 5173,
    host: '::',
    proxy: {
      '/auth': EXPRESS_TARGET,
      '/api': EXPRESS_TARGET,
      '/public': EXPRESS_TARGET,
    },
  },
})
