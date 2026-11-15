// e2e tests for the bot scanner tab: page load, enable toggle, saving settings
// (threshold toggles, signal enable, signal score), and dry runs (all accounts,
// by handle, with unsaved changes).
//
// The mock Mastodon server responds to the admin API calls the scanner makes.
// Account creation dates in defaultMockAccounts() are kept within 7 days so
// they pass the scanner's max_account_age_days=7 filter.

import { test, expect, type Page } from '@playwright/test'
import Database from 'better-sqlite3'
import { DB_PATH, resetMock, login as doLogin, waitForScannerOrDiagnose } from './helpers'

async function login(page: Page) {
  await doLogin(page)
  await waitForScannerOrDiagnose(page)
  // Wait for scanner config (delivered via SSE) to hydrate the form.
  // exact: true avoids the quick-start guide span which also contains "automatic scanning".
  await expect(page.getByText('Automatic scanning', { exact: true })).toBeVisible({ timeout: 5_000 })
}

// The handles textarea lives under the dry run's advanced options.
async function openHandlesMode(page: Page) {
  await page.getByRole('button', { name: '▸ Advanced options' }).click()
  await page.getByRole('radio', { name: 'Specific handles' }).click()
}

// The enable toggle button sits inside a flex row alongside the "Automatic
// scanning" heading paragraph. Two levels up from the <p> reaches that flex
// row; then we grab the only button in it.
function enableToggleBtn(page: Page) {
  return page
    .locator('p')
    .filter({ hasText: 'Automatic scanning' })
    .locator('xpath=../../button')
}

// Each threshold toggle (Silence/limit, Freeze, Suspend) is laid out as
// <button> immediately before its <label> in the same flex div.
// XPath preceding-sibling from the label avoids the ancestor-div ambiguity.
function thresholdToggleBtn(page: Page, labelText: string) {
  return page
    .locator('label')
    .filter({ hasText: labelText })
    .locator('xpath=preceding-sibling::button[1]')
}

test.describe('Bot scanner', () => {
  test.beforeEach(async ({ request }) => {
    await resetMock(request)
  })

  test('page loads with scanner heading, Stopped badge, and action buttons', async ({ page }) => {
    await login(page)

    await expect(page.getByRole('heading', { name: 'Bot Scanner' })).toBeVisible()
    await expect(page.getByText('Stopped', { exact: true })).toBeVisible()
    await expect(page.getByText('Automatic scanning', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '▶ Run now' })).toBeVisible()
    await expect(page.getByRole('button', { name: '🧪 Dry run', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '▸ Advanced options' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Save settings' })).toBeDisabled()
    await expect(page.getByText(/Nothing to save/)).toBeVisible()
  })

  test('enable toggle switches status badge from Stopped to Running and back', async ({ page }) => {
    await login(page)
    await expect(page.getByText('Stopped', { exact: true })).toBeVisible()

    await enableToggleBtn(page).click()
    await expect(page.getByText('Running', { exact: true })).toBeVisible()

    await enableToggleBtn(page).click()
    await expect(page.getByText('Stopped', { exact: true })).toBeVisible()
  })

  test.describe('Save settings', () => {
    test('silence/limit toggle marks form dirty; Save clears it', async ({ page }) => {
      await login(page)
      await expect(page.getByRole('button', { name: 'Save settings' })).toBeDisabled()
      await expect(page.getByText(/Nothing to save/)).toBeVisible()

      // silence is ON by default — toggling it OFF makes the form dirty
      await thresholdToggleBtn(page, 'Silence/limit').click()

      await expect(page.getByRole('button', { name: 'Save settings' })).toBeEnabled()
      await page.getByRole('button', { name: 'Save settings' }).click()
      await expect(page.getByRole('button', { name: 'Save settings' })).toBeDisabled()
      await expect(page.getByText(/Nothing to save/)).toBeVisible()
    })

    test('freeze toggle persists after save (verified via API)', async ({ page }) => {
      await login(page)

      const before = await page.evaluate(async () => {
        const c = await fetch('/api/scanner/config').then((r) => r.json()) as Record<string, unknown>
        return c['freeze_enabled'] as boolean
      })

      await thresholdToggleBtn(page, 'Freeze').click()
      await page.getByRole('button', { name: 'Save settings' }).click()
      await expect(page.getByRole('button', { name: 'Save settings' })).toBeDisabled()

      const after = await page.evaluate(async () => {
        const c = await fetch('/api/scanner/config').then((r) => r.json()) as Record<string, unknown>
        return c['freeze_enabled'] as boolean
      })
      expect(after).toBe(!before)
    })

    test('enabling "No profile picture" signal and changing its score persists', async ({ page }) => {
      await login(page)

      // Reset no_avatar to OFF so the test always starts from the same state.
      // A previous run may have saved it ON. misc_signals is written as a whole
      // blob, so fetch the current value first and only flip noAvatar within it.
      // x-requested-with is required by the server's CSRF middleware.
      await page.evaluate(async () => {
        const current = await fetch('/api/scanner/config').then((r) => r.json())
        await fetch('/api/scanner/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
          body: JSON.stringify({
            misc_signals: { ...current.misc_signals, noAvatar: { ...current.misc_signals.noAvatar, enabled: false } },
          }),
        })
      })

      // Reload so the form re-hydrates from the persisted DB state — avoids
      // the SSE race between the initial-config event and the broadcast from
      // the reset POST above.
      await page.reload()
      await expect(page.getByText('Automatic scanning', { exact: true })).toBeVisible({ timeout: 5_000 })

      // Expand "Account & signup checks" so the toggle is in the DOM.
      await page.locator('button').filter({ hasText: /Account & signup checks/ }).click()

      // The label span's row container is 3 DOM levels up; search descendants
      // from there (rather than requiring the toggle button to be a direct
      // child) since Toggle may wrap its <button> in another element (e.g.
      // for a disabled-state title, which a <button title> alone won't show
      // on hover in Firefox).
      const noAvatarSpan = page.locator('span').filter({ hasText: 'No profile picture' })
      const noAvatarToggle = noAvatarSpan.locator('xpath=../../..//button[1]')

      // After reload the initial SSE delivers misc_signals.noAvatar.enabled: false from DB.
      // Wait to confirm the toggle is OFF before clicking to enable.
      await expect(noAvatarToggle).toHaveClass(/bg-gray-200/, { timeout: 5_000 })

      // Enable — score input should now appear
      await noAvatarToggle.click()

      // Change the score to 20
      const scoreInput = noAvatarSpan.locator('xpath=../../..').locator('input[type="number"]')
      await scoreInput.fill('20')

      await expect(page.getByRole('button', { name: 'Save settings' })).toBeEnabled()
      await page.getByRole('button', { name: 'Save settings' }).click()
      await expect(page.getByRole('button', { name: 'Save settings' })).toBeDisabled()

      const saved = await page.evaluate(async () => {
        const c = await fetch('/api/scanner/config').then((r) => r.json()) as { misc_signals: { noAvatar: { enabled: boolean; score: number } } }
        return { enabled: c.misc_signals.noAvatar.enabled, score: c.misc_signals.noAvatar.score }
      })
      expect(saved.enabled).toBe(true)
      expect(saved.score).toBe(20)
    })

    test('adding a custom keyword group with "Whole words only" unchecked persists wordBoundary: false', async ({ page }) => {
      await login(page)

      // Start from a clean slate so a previous run's group doesn't linger.
      await page.evaluate(async () => {
        await fetch('/api/scanner/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
          body: JSON.stringify({ custom_keyword_groups: null }),
        })
      })
      await page.reload()
      await expect(page.getByText('Automatic scanning', { exact: true })).toBeVisible({ timeout: 5_000 })

      await page.locator('button').filter({ hasText: /Custom keyword groups/ }).click()
      await page.getByRole('button', { name: '+ Add group' }).click()

      await page.getByPlaceholder('e.g. Gambling terms').fill('Test group')
      await page.getByPlaceholder(/casino/).fill('wholesale')

      const wordBoundaryCheckbox = page.getByRole('checkbox', { name: 'Whole words only' })
      await expect(wordBoundaryCheckbox).toBeChecked()
      await wordBoundaryCheckbox.uncheck()

      await page.getByRole('button', { name: 'Add group' }).click()

      await expect(page.getByRole('button', { name: 'Save settings' })).toBeEnabled()
      await page.getByRole('button', { name: 'Save settings' }).click()
      await expect(page.getByRole('button', { name: 'Save settings' })).toBeDisabled()

      const saved = await page.evaluate(async () => {
        const c = await fetch('/api/scanner/config').then((r) => r.json()) as { custom_keyword_groups: Array<{ label: string; wordBoundary?: boolean }> }
        return c.custom_keyword_groups
      })
      expect(saved).toHaveLength(1)
      expect(saved[0]).toMatchObject({ label: 'Test group', wordBoundary: false })
    })
  })

  test.describe('Signup country default score', () => {
    test('setting a default score and a per-country override persists and re-hydrates after reload', async ({ page }) => {
      await login(page)

      // Start from a clean slate: an IPQS key (so the "IPQS IP Checks" section
      // renders at all) and the country signal reset to disabled/empty. A key is
      // just stored, never validated against the real IPQS API on save, so any
      // string works here.
      await page.evaluate(async () => {
        await fetch('/api/scanner/ipqs-key', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
          body: JSON.stringify({ api_key: 'e2e-test-fake-ipqs-key' }),
        })
        const current = await fetch('/api/scanner/config').then((r) => r.json())
        await fetch('/api/scanner/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
          body: JSON.stringify({
            ip_reputation_vendor: 'ipqs',
            ipqs_enabled: true,
            ipqs_ip_signals: { ...current.ipqs_ip_signals, country: { enabled: false, entries: [], defaultScore: null } },
          }),
        })
      })

      await page.reload()
      await expect(page.getByText('Automatic scanning', { exact: true })).toBeVisible({ timeout: 5_000 })

      // Expand "Individual signals" so the IPQS IP Checks section (and the
      // Signup country row) is in the DOM.
      await page.locator('button').filter({ hasText: /Individual signals/ }).click()

      // Enable the "Signup country" signal itself. The toggle button is a
      // sibling of the label span's wrapping div (see CountryTable's header).
      const countrySpan = page.locator('span').filter({ hasText: 'Signup country' })
      await countrySpan.locator('xpath=../preceding-sibling::button[1]').click()

      // Enable the default score (comes on at 20) then change it to 42.
      const defaultLabel = page.getByText('Default score for all other countries')
      await defaultLabel.locator('xpath=preceding-sibling::button[1]').click()
      const defaultScoreInput = defaultLabel.locator('xpath=following-sibling::input[1]')
      await expect(defaultScoreInput).toHaveValue('20')
      await defaultScoreInput.fill('42')

      // Add a specific country override for Germany — it should win over the
      // default when scoring a DE signup.
      await page.getByRole('button', { name: '+ Add country' }).click()
      const countrySearch = page.getByPlaceholder('Search country…')
      await countrySearch.fill('Germany (DE)')
      await countrySearch.locator('xpath=following-sibling::input[1]').fill('77')

      await expect(page.getByRole('button', { name: 'Save settings' })).toBeEnabled()
      await page.getByRole('button', { name: 'Save settings' }).click()
      await expect(page.getByRole('button', { name: 'Save settings' })).toBeDisabled()

      const saved = await page.evaluate(async () => {
        const c = await fetch('/api/scanner/config').then((r) => r.json()) as { ipqs_ip_signals: { country: unknown } }
        return c.ipqs_ip_signals.country
      })
      expect(saved).toEqual({ enabled: true, entries: [{ code: 'DE', score: 77 }], defaultScore: 42 })

      // Reload and confirm the form re-hydrates the saved values from the DB.
      await page.reload()
      await expect(page.getByText('Automatic scanning', { exact: true })).toBeVisible({ timeout: 5_000 })
      await page.locator('button').filter({ hasText: /Individual signals/ }).click()
      await expect(page.getByPlaceholder('Search country…')).toHaveValue('Germany (DE)')
      await expect(page.getByText('Default score for all other countries').locator('xpath=following-sibling::input[1]')).toHaveValue('42')

      // Clean up so later tests (and other spec files sharing this DB) don't
      // see a stray IPQS key or an enabled country signal.
      await page.evaluate(async () => {
        await fetch('/api/scanner/ipqs-key', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
          body: JSON.stringify({ api_key: null }),
        })
        const current = await fetch('/api/scanner/config').then((r) => r.json())
        await fetch('/api/scanner/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
          body: JSON.stringify({
            ipqs_ip_signals: { ...current.ipqs_ip_signals, country: { enabled: false, entries: [], defaultScore: null } },
          }),
        })
      })
    })

    test('turning the default score off clears it back to null', async ({ page }) => {
      await login(page)

      // Start with the country signal enabled and a default score already set,
      // bypassing the UI so this test only has to exercise the "turn off" step.
      await page.evaluate(async () => {
        await fetch('/api/scanner/ipqs-key', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
          body: JSON.stringify({ api_key: 'e2e-test-fake-ipqs-key' }),
        })
        const current = await fetch('/api/scanner/config').then((r) => r.json())
        await fetch('/api/scanner/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
          body: JSON.stringify({
            ip_reputation_vendor: 'ipqs',
            ipqs_enabled: true,
            ipqs_ip_signals: { ...current.ipqs_ip_signals, country: { enabled: true, entries: [], defaultScore: 15 } },
          }),
        })
      })

      await page.reload()
      await expect(page.getByText('Automatic scanning', { exact: true })).toBeVisible({ timeout: 5_000 })
      await page.locator('button').filter({ hasText: /Individual signals/ }).click()

      const defaultLabel = page.getByText('Default score for all other countries')
      const defaultScoreInput = defaultLabel.locator('xpath=following-sibling::input[1]')
      await expect(defaultScoreInput).toHaveValue('15')
      await defaultLabel.locator('xpath=preceding-sibling::button[1]').click()
      await expect(defaultScoreInput).not.toBeVisible()

      await expect(page.getByRole('button', { name: 'Save settings' })).toBeEnabled()
      await page.getByRole('button', { name: 'Save settings' }).click()
      await expect(page.getByRole('button', { name: 'Save settings' })).toBeDisabled()

      const saved = await page.evaluate(async () => {
        const c = await fetch('/api/scanner/config').then((r) => r.json()) as { ipqs_ip_signals: { country: { defaultScore: unknown } } }
        return c.ipqs_ip_signals.country.defaultScore
      })
      expect(saved).toBeNull()

      // Clean up: same as the test above.
      await page.evaluate(async () => {
        await fetch('/api/scanner/ipqs-key', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
          body: JSON.stringify({ api_key: null }),
        })
        const current = await fetch('/api/scanner/config').then((r) => r.json())
        await fetch('/api/scanner/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
          body: JSON.stringify({
            ipqs_ip_signals: { ...current.ipqs_ip_signals, country: { enabled: false, entries: [], defaultScore: null } },
          }),
        })
      })
    })

    test('a negative score persists, letting a country lower an account\'s risk score', async ({ page }) => {
      await login(page)

      await page.evaluate(async () => {
        await fetch('/api/scanner/ipqs-key', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
          body: JSON.stringify({ api_key: 'e2e-test-fake-ipqs-key' }),
        })
        const current = await fetch('/api/scanner/config').then((r) => r.json())
        await fetch('/api/scanner/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
          body: JSON.stringify({
            ip_reputation_vendor: 'ipqs',
            ipqs_enabled: true,
            ipqs_ip_signals: { ...current.ipqs_ip_signals, country: { enabled: false, entries: [], defaultScore: null } },
          }),
        })
      })

      await page.reload()
      await expect(page.getByText('Automatic scanning', { exact: true })).toBeVisible({ timeout: 5_000 })
      await page.locator('button').filter({ hasText: /Individual signals/ }).click()

      const countrySpan = page.locator('span').filter({ hasText: 'Signup country' })
      await countrySpan.locator('xpath=../preceding-sibling::button[1]').click()

      // Set a negative default score (real-person discount for every country).
      const defaultLabel = page.getByText('Default score for all other countries')
      await defaultLabel.locator('xpath=preceding-sibling::button[1]').click()
      const defaultScoreInput = defaultLabel.locator('xpath=following-sibling::input[1]')
      await defaultScoreInput.fill('-10')

      // And a negative score on a specific country entry too.
      await page.getByRole('button', { name: '+ Add country' }).click()
      const countrySearch = page.getByPlaceholder('Search country…')
      await countrySearch.fill('Iceland (IS)')
      await countrySearch.locator('xpath=following-sibling::input[1]').fill('-25')

      await expect(page.getByRole('button', { name: 'Save settings' })).toBeEnabled()
      await page.getByRole('button', { name: 'Save settings' }).click()
      await expect(page.getByRole('button', { name: 'Save settings' })).toBeDisabled()

      const saved = await page.evaluate(async () => {
        const c = await fetch('/api/scanner/config').then((r) => r.json()) as { ipqs_ip_signals: { country: unknown } }
        return c.ipqs_ip_signals.country
      })
      expect(saved).toEqual({ enabled: true, entries: [{ code: 'IS', score: -25 }], defaultScore: -10 })

      await page.evaluate(async () => {
        await fetch('/api/scanner/ipqs-key', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
          body: JSON.stringify({ api_key: null }),
        })
        const current = await fetch('/api/scanner/config').then((r) => r.json())
        await fetch('/api/scanner/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
          body: JSON.stringify({
            ipqs_ip_signals: { ...current.ipqs_ip_signals, country: { enabled: false, entries: [], defaultScore: null } },
          }),
        })
      })
    })
  })

  test.describe('Dry run', () => {
    test('dry run all shows preview panel with all mock accounts', async ({ page }) => {
      await login(page)

      await page.getByRole('button', { name: '🧪 Dry run', exact: true }).click()

      await expect(page.getByText('Dry Run Preview')).toBeVisible({ timeout: 15_000 })
      await expect(page.getByText('No changes were made.')).toBeVisible()
      await expect(page.getByText(/3 accounts checked/)).toBeVisible()
      await expect(page.getByText('@alice')).toBeVisible()
      await expect(page.getByText('@spambot')).toBeVisible()
    })

    test('dry run handles scores a specific account by username', async ({ page }) => {
      await login(page)

      await openHandlesMode(page)
      await page.locator('textarea[placeholder*="alice"]').fill('alice')
      await page.getByRole('button', { name: '🧪 Dry run', exact: true }).click()

      await expect(page.getByText('Dry Run Preview')).toBeVisible({ timeout: 15_000 })
      await expect(page.getByText('@alice')).toBeVisible()
      await expect(page.getByText('1 accounts checked')).toBeVisible()
    })

    test('"Unsaved changes" mode enables when form is dirty and runs a preview', async ({ page }) => {
      await login(page)

      const unsavedBtn = page.locator('button', { hasText: 'Unsaved changes' })
      await expect(unsavedBtn).toBeDisabled()

      // Make the form dirty by toggling silence off
      await thresholdToggleBtn(page, 'Silence/limit').click()
      await expect(unsavedBtn).toBeEnabled()

      // Switch to unsaved mode, then run the dry run
      await unsavedBtn.click()
      await page.getByRole('button', { name: '🧪 Dry run', exact: true }).click()

      await expect(page.getByText('Dry Run Preview')).toBeVisible({ timeout: 15_000 })
      await expect(page.getByText('No changes were made.')).toBeVisible()
    })

    test('dry run result panel can be dismissed with the ✕ Dismiss button', async ({ page }) => {
      await login(page)
      await page.getByRole('button', { name: '🧪 Dry run', exact: true }).click()
      await expect(page.getByText('Dry Run Preview')).toBeVisible({ timeout: 15_000 })

      // The result panel dismiss button contains '✕' (distinct from the guide's 'Dismiss')
      await page.locator('button').filter({ hasText: /✕/ }).click()

      await expect(page.getByText('Dry Run Preview')).not.toBeVisible()
    })

    test('Copy results button copies a markdown summary of the account to the clipboard', async ({ page, context }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'])
      await login(page)

      await page.getByRole('button', { name: '🧪 Dry run', exact: true }).click()
      await expect(page.getByText('Dry Run Preview')).toBeVisible({ timeout: 15_000 })

      await page.getByText('@alice').click()
      const copyBtn = page.getByRole('button', { name: 'Copy results' })
      await copyBtn.click()
      await expect(copyBtn).toHaveAttribute('title', 'Copied!')

      const clipboardText = await page.evaluate(() => navigator.clipboard.readText())
      expect(clipboardText).toContain('@alice')
      expect(clipboardText).toMatch(/score \d+/)
    })

    test('clicking Copy results does not collapse the entry', async ({ page, context }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'])
      await login(page)

      await page.getByRole('button', { name: '🧪 Dry run', exact: true }).click()
      await expect(page.getByText('Dry Run Preview')).toBeVisible({ timeout: 15_000 })

      await page.getByText('@alice').click()
      const signalsHeading = page.getByText(/Signals detected/)
      await expect(signalsHeading).toBeVisible()
      await page.getByRole('button', { name: 'Copy results' }).click()
      await expect(signalsHeading).toBeVisible()
    })

    test('shows "would be silenced" summary when threshold is below spambot score', async ({ page }) => {
      await login(page)

      // Lower silence threshold so spambot (score ≥ 20) would be actioned.
      await page.evaluate(async () => {
        await fetch('/api/scanner/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
          body: JSON.stringify({ silence_enabled: true, silence_threshold: 10 }),
        })
      })

      await page.reload()
      await expect(page.getByText('Automatic scanning', { exact: true })).toBeVisible({ timeout: 5_000 })

      // An earlier spec's real scan silences spambot, and the reset mock shows it
      // unsilenced, so the preview would treat it as reinstated and predict no
      // action. Forget the scanner's earlier actions on it.
      const db = new Database(DB_PATH)
      try {
        db.pragma('busy_timeout = 5000')
        db.prepare(`DELETE FROM scanner_actions WHERE account_id = '102'`).run()
      } finally {
        db.close()
      }

      await openHandlesMode(page)
      await page.locator('textarea[placeholder*="alice"]').fill('spambot')
      await page.getByRole('button', { name: '🧪 Dry run', exact: true }).click()
      await expect(page.getByText('Dry Run Preview')).toBeVisible({ timeout: 15_000 })
      // ScanResultPanel renders "N would be silenced/limited" in the header when
      // at least one account's predicted_action === 'silenced' in dry-run mode.
      await expect(page.getByText(/would be silenced/i)).toBeVisible()

      // Restore default threshold.
      await page.evaluate(async () => {
        await fetch('/api/scanner/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
          body: JSON.stringify({ silence_threshold: 70 }),
        })
      })
    })
  })

  test.describe('Score accuracy', () => {
    test('spambot receives a non-zero score with default signals', async ({ page }) => {
      await login(page)

      // Call run-handles via the authenticated browser session so the session
      // cookie is included. spambot has bot:true (botSelfReport=15) and no
      // display name (noDisplayName=5), so score ≥ 20 with defaults.
      const result = await page.evaluate(async () => {
        const res = await fetch('/api/scanner/run-handles', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
          body: JSON.stringify({ handles: ['spambot'] }),
        })
        return res.json() as Promise<{ preview: Array<{ username: string; score: number }> }>
      })

      const spambot = result.preview?.find((e: { username: string }) => e.username === 'spambot')
      expect(spambot).toBeDefined()
      expect(spambot!.score).toBeGreaterThan(0)
    })
  })

  test.describe('Save settings', () => {
    test('suspend toggle (with confirmation modal) persists after save', async ({ page }) => {
      await login(page)

      // Reset to known state: suspend OFF
      await page.evaluate(async () => {
        await fetch('/api/scanner/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
          body: JSON.stringify({ suspend_enabled: false }),
        })
      })
      await page.reload()
      await expect(page.getByText('Automatic scanning', { exact: true })).toBeVisible({ timeout: 5_000 })

      // Clicking the Suspend toggle opens the "destructive action" confirmation modal
      await thresholdToggleBtn(page, 'Suspend').click()
      await expect(page.getByRole('heading', { name: /Enable account suspension/i })).toBeVisible()

      // Confirm, then save
      await page.getByRole('button', { name: 'Enable suspend' }).click()
      await page.getByRole('button', { name: 'Save settings' }).click()
      await expect(page.getByRole('button', { name: 'Save settings' })).toBeDisabled()

      const saved = await page.evaluate(async () => {
        const c = await fetch('/api/scanner/config').then((r) => r.json()) as Record<string, unknown>
        return c['suspend_enabled'] as boolean
      })
      expect(saved).toBe(true)

      // Clean up: turn suspend back off so subsequent tests start from a known state
      await page.evaluate(async () => {
        await fetch('/api/scanner/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
          body: JSON.stringify({ suspend_enabled: false }),
        })
      })
    })
  })

  test.describe('Run now', () => {
    test('Run now button triggers a real scan and shows last-scan stats', async ({ page }) => {
      await login(page)

      // Run now is only enabled when the form is clean (no unsaved changes)
      await expect(page.getByRole('button', { name: '▶ Run now' })).toBeEnabled()

      await page.getByRole('button', { name: '▶ Run now' }).click()

      // After the scan completes the SSE broadcasts the updated config;
      // the UI renders "Last scan: N checked" below the Save button.
      // The scan is fast enough that the transient "⏳ Scanning…" state may
      // not be observable — we assert only on the final outcome.
      await expect(page.getByText(/Last scan:.*checked/)).toBeVisible({ timeout: 15_000 })

      // Button returns to enabled once the scan is done
      await expect(page.getByRole('button', { name: '▶ Run now' })).toBeEnabled()
    })
  })

  test.describe('API access sub-route', () => {
    test('navigating to bot_scanner/api-access renders the API docs heading', async ({ page }) => {
      await login(page)

      // Direct URL navigation to the api-access sub-route — equivalent to
      // clicking the "API access" link inside the bot scanner settings card.
      await page.goto('/localhost/bot_scanner/api-access')

      await expect(
        page.getByRole('heading', { name: 'Bot scanner API access' })
      ).toBeVisible({ timeout: 5_000 })

      // Back link returns to the main bot scanner page
      await page.getByRole('link', { name: /Back to bot scanner/i }).click()
      await expect(page.getByRole('heading', { name: 'Bot Scanner' })).toBeVisible()
    })
  })
})
