// End-to-end tests for the OAuth auth flow against the mock Mastodon server.
// The mock server lives at http://localhost:4777 and auto-approves every OAuth
// request. Use /mock-control/* endpoints to change its behaviour per-test.
//
// These tests require the dev server to have been started with
// INSTANCE_DOMAIN=localhost and ALLOW_TEST_INSTANCE=http://localhost:4777 (set
// automatically by webServer in playwright.config.ts when playwright launches
// the server itself). Core (OSS) is single-instance: there is no free-text
// "Instance URL" field to fill — Login.tsx locks sign-in to INSTANCE_DOMAIN and
// the button submits that locked instance once /auth/signup-mode resolves.

import { test, expect } from '@playwright/test'
import { MOCK_URL, resetMock, login } from './helpers'

test.describe('OAuth login flow', () => {
  test.beforeEach(async ({ request }) => {
    await resetMock(request)
  })

  test('successful admin login lands on bot_scanner page', async ({ page }) => {
    await login(page)

    // Full OAuth round-trip: login → mock authorize (auto-redirect) → callback → app
    await page.waitForURL('**/bot_scanner', { timeout: 15_000 })
    await expect(page).toHaveURL(/\/localhost\/bot_scanner/)

    // Authenticated layout shows the app header and sign-out button
    await expect(page.getByRole('heading', { name: 'Fediponics' })).toBeVisible()
    await expect(page.getByRole('button', { name: /sign out/i })).toBeVisible()
  })

  test('non-staff user (permissions=0) is redirected with not_staff error', async ({ page, request }) => {
    await request.post(`${MOCK_URL}/mock-control/account`, {
      data: { username: 'regularuser', role: { name: 'user', permissions: '0' } },
    })

    await login(page)

    await page.waitForURL('**/signin?error=not_staff', { timeout: 15_000 })
    await expect(page.getByText(/must be a staff member/i)).toBeVisible()
  })

  test('sign out returns to login page', async ({ page }) => {
    // Log in
    await login(page)
    await page.waitForURL('**/bot_scanner', { timeout: 15_000 })

    // Sign out
    await page.getByRole('button', { name: /sign out/i }).click()

    // Should return to unauthenticated login view
    await expect(page.getByRole('heading', { name: 'Fediponics' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Sign in with Mastodon' })).toBeVisible()
  })

  test('/auth/status returns authenticated=true after login', async ({ page }) => {
    await login(page)
    await page.waitForURL('**/bot_scanner', { timeout: 15_000 })

    // Fetch /auth/status from inside the browser so the session cookie is included.
    // The Vite dev proxy forwards /auth/* to Express.
    const body = await page.evaluate(async () => {
      const res = await fetch('/auth/status')
      return res.json() as Promise<{ authenticated: boolean; username?: string; instance_url?: string }>
    })
    expect(body.authenticated).toBe(true)
    expect(body.username).toBe('testadmin')
    expect(body.instance_url).toBe(MOCK_URL)
  })
})
