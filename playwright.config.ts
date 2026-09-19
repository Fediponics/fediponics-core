import { defineConfig } from '@playwright/test'
import path from 'node:path'

const MOCK_MASTODON_PORT = '4777'
const MOCK_MASTODON_URL = `http://localhost:${MOCK_MASTODON_PORT}`

// Separate ports so e2e tests can run alongside the dev server. (3001 is
// deliberately avoided: it's a common default for unrelated local dev
// servers on a shared machine.)
const TEST_EXPRESS_PORT = '3097'
const TEST_VITE_PORT = '5174'
// Vite only proxies /auth, /api, /public (see vite.config.ts) — /webhooks
// isn't one of them, so tests that need to POST a webhook directly must hit
// the Express server's own origin rather than going through the app's baseURL.
const TEST_EXPRESS_URL = `http://localhost:${TEST_EXPRESS_PORT}`

// Isolated from the file `pnpm dev` uses (masto-admin.sqlite in cwd) so an
// e2e run never reads or accumulates real local dev data. Exported so a spec
// that needs to reach into the db directly (rather than through the app's
// own API) opens the same file the server it's testing actually uses.
const TEST_DB_PATH = path.join(process.cwd(), 'masto-admin.e2e.sqlite')

export default defineConfig({
  testDir: './tests',
  workers: 1,
  reporter: process.env.CI
    ? [['list'], ['github'], ['json', { outputFile: 'test-results/results.json' }], ['html', { open: 'never' }]]
    : 'list',
  use: { baseURL: `http://localhost:${TEST_VITE_PORT}` },
  webServer: [
    {
      command: 'pnpm dev:e2e',
      url: `http://localhost:${TEST_EXPRESS_PORT}/auth/status`,
      reuseExistingServer: false,
      timeout: 60_000,
      // Surface the Express server's console output (e.g. '[auth] callback error:',
      // 'Token exchange failed') in CI logs. Without this Playwright swallows
      // webServer stdout/stderr, hiding the server-side reason a login hangs.
      stdout: 'pipe',
      stderr: 'pipe',
      // AUTH_RATE_LIMIT_MAX: the suite drives ~20 logins from one IP within the
      // limiter's 15-min window (each login = login+callback = 2 hits). The
      // production default of 30 trips around test 16; raise it well clear.
      env: {
        // Core (OSS) is single-instance: sign-in is locked to INSTANCE_DOMAIN.
        // Includes the mock's port: instance-lock.ts's getLockedDomain (used
        // for the actual single-instance lock check) always strips it down to
        // a bare hostname, so the lock check itself only ever compares
        // "localhost" regardless — but Login.tsx also needs the value it
        // submits to /auth/login to reach the mock's actual port, which
        // getLockedDomainWithPort preserves from this same env var. Without
        // the port here, /auth/login would build "https://localhost" (port
        // 443), which doesn't match ALLOW_TEST_INSTANCE below and gets
        // rejected as a private host. ALLOW_TEST_INSTANCE is what actually
        // exempts the mock from the HTTPS/SSRF checks.
        INSTANCE_DOMAIN: `localhost:${MOCK_MASTODON_PORT}`,
        ALLOW_TEST_INSTANCE: MOCK_MASTODON_URL,
        // A throwaway key: e2e never needs to decrypt anything persisted by a
        // previous run (DB_PATH below starts from a dedicated e2e file), so a
        // fresh random key each run is fine and keeps no real secret in the repo.
        FEDIPONICS_ENCRYPTION_KEY: process.env.FEDIPONICS_ENCRYPTION_KEY ?? 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
        PREVIEW_DEBOUNCE_MS: '0', SCAN_RUN_DEBOUNCE_MS: '0', AUTH_RATE_LIMIT_MAX: '1000',
        PORT: TEST_EXPRESS_PORT, VITE_PORT: TEST_VITE_PORT,
        // Without this the server falls back to masto-admin.sqlite in cwd —
        // the same file `pnpm dev` uses — so e2e runs would silently read and
        // accumulate real dev data instead of starting from a clean slate.
        DB_PATH: TEST_DB_PATH,
        // Points every IFTAS list's CSV export at the mock server instead of
        // the real Google Sheets URLs — see iftas-catalog.ts. The manual
        // "Check now" cooldown is normally 1 hour, global per list; tests
        // need to trigger it repeatedly against the same handful of list ids.
        IFTAS_CSV_BASE_URL: `${MOCK_MASTODON_URL}/mock-iftas`,
        IFTAS_MANUAL_REFRESH_COOLDOWN_MS: '0',
      },
    },
    {
      command: 'pnpm exec tsx tests/mock-mastodon.ts',
      url: `${MOCK_MASTODON_URL}/api/v2/instance`,
      reuseExistingServer: !process.env.CI,
      timeout: 10_000,
      env: { MOCK_MASTODON_PORT },
    },
  ],
})

export { MOCK_MASTODON_URL, TEST_EXPRESS_URL, TEST_DB_PATH }
