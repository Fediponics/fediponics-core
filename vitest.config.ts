import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
// Synced from the private repo's src/core/vite-saas-resolver.mjs (rsync maps
// src/core/ -> src/). This OSS mirror has only the core layer, so every seam
// falls back to its core default.
import { saasElseCorePlugin } from './src/vite-saas-resolver.mjs'

export default defineConfig({
  plugins: [
    // Must precede react() so files resolved here still pass through the React transform.
    saasElseCorePlugin({ layers: ['src/client'] }),
    react(),
  ],
  test: {
    environment: 'node',
    setupFiles: ['src/test-setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    coverage: {
      provider: 'v8',
      include: ['src/server/**/*.ts', 'src/shared/**/*.ts', 'src/client/**/*.{ts,tsx}'],
      exclude: ['**/*.test.{ts,tsx}', '**/*.d.ts', 'src/server/index.ts', 'src/server/test-helpers.ts', 'src/server/db/test-accounts.ts'],
      reporter: ['text', 'json-summary'],
    },
  },
})
