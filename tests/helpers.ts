// Shared helpers for the e2e specs: the mock base URL, per-test mock reset, and
// a diagnostic wrapper around the post-login navigation wait.

import { type APIRequestContext, type Page } from '@playwright/test'
import { MOCK_MASTODON_URL, TEST_EXPRESS_URL, TEST_DB_PATH } from '../playwright.config'

export const MOCK_URL = MOCK_MASTODON_URL
export const EXPRESS_URL = TEST_EXPRESS_URL
export const DB_PATH = TEST_DB_PATH

export async function resetMock(request: APIRequestContext) {
  await request.post(`${MOCK_URL}/mock-control/reset`)
}

// Core (OSS) is single-instance: Login.tsx has no fillable "Instance URL"
// field. It fetches /auth/signup-mode, shows the locked instance as read-only
// text, and enables "Sign in with Mastodon" once that domain is known — so
// logging in is just: go to /signin, wait for the domain to resolve, click.
export async function login(page: Page) {
  await page.goto('/signin')
  await page.waitForResponse('**/auth/signup-mode')
  await page.getByRole('button', { name: 'Sign in with Mastodon' }).click()
}

// waitForURL on its own only reports "timed out". On timeout, capture where the
// browser actually stalled (callback error page? login page with ?error=? a 429
// rate-limit body?) and what the server thinks the auth state is, so the failure
// log points straight at the root cause instead of just "navigation timeout".
export async function waitForScannerOrDiagnose(page: Page) {
  try {
    await page.waitForURL('**/bot_scanner', { timeout: 15_000 })
  } catch (err) {
    const url = page.url()
    const body = await page.evaluate(() => document.body?.innerText?.slice(0, 600) ?? '').catch(() => '(unreadable)')
    const status = await page.evaluate(async () => {
      try { return await (await fetch('/auth/status')).text() } catch (e) { return `fetch failed: ${String(e)}` }
    }).catch(() => '(status unreadable)')
    throw new Error(
      `login() did not reach bot_scanner within 15s.\n` +
      `  current URL: ${url}\n` +
      `  /auth/status: ${status}\n` +
      `  page body: ${body}\n` +
      `  original: ${(err as Error).message}`
    )
  }
}

// Convenience combining login() + waitForScannerOrDiagnose(), matching the
// pattern nearly every spec in this suite needs.
export async function loginAndWaitForScanner(page: Page) {
  await login(page)
  await waitForScannerOrDiagnose(page)
}
