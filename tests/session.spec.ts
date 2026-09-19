// Auth/session invariant tests: unauthenticated redirect, session persistence,
// already-logged-in redirect, and non-admin staff login.

import { test, expect } from '@playwright/test'
import { MOCK_URL, resetMock, login, waitForScannerOrDiagnose } from './helpers'

test.describe('Session', () => {
  test.beforeEach(async ({ request }) => {
    await resetMock(request)
  })

  test('unauthenticated access to a protected route redirects to login', async ({ page }) => {
    await page.goto('/localhost/bot_scanner')
    // App.tsx: unauthenticated /* routes get <Navigate to="/signin" replace />
    await page.waitForURL('**/signin', { timeout: 5_000 })
    await expect(page.getByRole('heading', { name: 'Fediponics' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Sign in with Mastodon' })).toBeVisible()
  })

  test('authenticated session survives a page reload', async ({ page }) => {
    await login(page)
    await waitForScannerOrDiagnose(page)

    await page.reload()

    await expect(page).toHaveURL(/\/localhost\/bot_scanner/, { timeout: 5_000 })
    await expect(page.getByRole('button', { name: /sign out/i })).toBeVisible()
  })

  test('authenticated user visiting / is redirected to bot_scanner', async ({ page }) => {
    await login(page)
    await waitForScannerOrDiagnose(page)

    await page.goto('/')

    // App.tsx redirects authenticated users from / to their instance's bot_scanner
    await expect(page).toHaveURL(/\/localhost\/bot_scanner/, { timeout: 5_000 })
    await expect(page.getByRole('heading', { name: 'Bot Scanner' })).toBeVisible()
  })

  test('externally invalidated session is detected on the next page load', async ({ page }) => {
    await login(page)
    await waitForScannerOrDiagnose(page)

    // Simulate a session being invalidated from outside the app (e.g. another
    // tab, server restart) by calling /auth/logout from inside the browser so
    // the session cookie is cleared server-side without the user clicking the
    // sign-out button.
    await page.evaluate(async () => {
      await fetch('/auth/logout', {
        method: 'POST',
        headers: { 'x-requested-with': 'XMLHttpRequest' },
      })
    })

    // A full page reload re-triggers useAuthState → /auth/status returns
    // authenticated:false → the app renders the login page.
    await page.goto('/localhost/bot_scanner')
    await page.waitForURL('**/signin', { timeout: 5_000 })
    await expect(page.getByRole('button', { name: 'Sign in with Mastodon' })).toBeVisible()
  })

  test('non-admin staff member (moderator permissions) can sign in', async ({ page, request }) => {
    // Mastodon permissions bitmask: 0 = regular user (blocked), non-zero = some staff role
    await request.post(`${MOCK_URL}/mock-control/account`, {
      data: { username: 'moduser', role: { name: 'Moderator', permissions: '1' } },
    })

    await login(page)

    await waitForScannerOrDiagnose(page)
    await expect(page.getByRole('button', { name: /sign out/i })).toBeVisible()
  })
})
