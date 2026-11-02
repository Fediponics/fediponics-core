import 'dotenv/config' // before vite-sse-proxy.mjs, which reads PORT at import time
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
        // 'index.html'): it would otherwise win over the network navigation
        // rule and silently serve a stale cached shell.
        navigateFallback: undefined,
        // The precache route would otherwise map "/" to the precached
        // index.html and serve the old build there.
        directoryIndex: null,
        runtimeCaching: [
          {
            urlPattern: ({ request }) => request.mode === 'navigate',
            handler: 'NetworkOnly',
            options: {
              // Only on a network failure. The precached shell always matches
              // the precached assets, unlike a separate HTML cache.
              precacheFallback: { fallbackURL: 'index.html' },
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
    port: parseInt(process.env.VITE_PORT ?? '5180', 10),
    // Only strict when VITE_PORT is explicitly set (the e2e harness in
    // playwright.config.ts, which hardcodes baseURL to that port): a silent
    // fallback there would run tests against the wrong origin, surfacing as
    // confusing timeouts instead of a clear "address already in use". Plain
    // `pnpm dev` keeps Vite's normal behavior of trying the next free port.
    strictPort: !!process.env.VITE_PORT,
    host: '::',
    proxy: {
      '/auth': EXPRESS_TARGET,
      '/api': EXPRESS_TARGET,
      '/public': EXPRESS_TARGET,
    },
  },
})
