import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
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
