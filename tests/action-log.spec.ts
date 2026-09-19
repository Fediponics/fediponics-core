// e2e tests for the Action Log tab: structural rendering and an automatic
// Silence/Limit entry for spambot after a real scan with a lowered threshold.
//
// spambot has bot:true (+15 botSelfReport) and no display name (+5 noDisplayName),
// giving a score ≥ 20 with default signals. Setting silence_threshold to 10
// ensures the scanner automatically silences it and writes an action log entry.

import { test, expect, type Page } from '@playwright/test'
import { resetMock, login, waitForScannerOrDiagnose } from './helpers'

async function loginToScanner(page: Page) {
  await login(page)
  await waitForScannerOrDiagnose(page)
  await expect(page.getByText('Automatic scanning', { exact: true })).toBeVisible({ timeout: 5_000 })
}

test.describe('Action Log', () => {
  test.beforeEach(async ({ request }) => {
    await resetMock(request)
  })

  test('renders heading and description text', async ({ page }) => {
    await loginToScanner(page)

    await page.getByRole('button', { name: 'Action Log' }).click()
    await expect(page.getByRole('heading', { name: 'Action Log' })).toBeVisible()
    // Description paragraph is always rendered regardless of entry count
    await expect(page.getByText('Actions taken on accounts in this instance')).toBeVisible()
  })

  test('Copy results button copies a markdown summary of a scanner action to the clipboard', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await loginToScanner(page)

    // A manual admin action (see the test below) records no scan_reasons/before_state
    // and so isn't expandable — trigger a real scanner-driven silence instead, which
    // gives the row scoring details for Copy results to actually copy.
    await page.evaluate(async () => {
      await fetch('/api/scanner/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
        body: JSON.stringify({ silence_enabled: true, silence_threshold: 10 }),
      })
      await fetch('/api/scanner/run', { method: 'POST', headers: { 'x-requested-with': 'XMLHttpRequest' } })
    })

    await page.getByRole('button', { name: 'Action Log' }).click()
    // Scope to a scanner-sourced row specifically ("scanner (manual run)"): the
    // table accumulates entries across test runs, and an admin-sourced
    // @spambot/Silence-Limit row (no scan_reasons, not expandable) can otherwise
    // sort ahead of the fresh scanner-sourced row this test just triggered.
    const row = page.locator('tbody tr')
      .filter({ hasText: '@spambot' })
      .filter({ hasText: 'Silence/Limit' })
      .filter({ hasText: 'scanner (manual run)' })
      .first()
    await expect(row).toBeVisible({ timeout: 10_000 })
    await row.click()

    const copyBtn = page.getByRole('button', { name: 'Copy results' })
    await copyBtn.click()
    await expect(copyBtn).toHaveAttribute('title', 'Copied!')

    const clipboardText = await page.evaluate(() => navigator.clipboard.readText())
    expect(clipboardText).toContain('@spambot')
    expect(clipboardText).toMatch(/score \d+/)
    // The action log's summary carries context the other two views don't: where
    // the action came from. ("Before action:" is asserted separately below —
    // spambot starts with a clean/approved status, so it wouldn't appear here.)
    expect(clipboardText).toContain('Source: scanner (manual run)')
  })

  test('copied summary for a previously-pending account includes its before-action status', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await loginToScanner(page)

    // newjoiner starts unapproved ("Pending") in the mock data — unlike spambot,
    // this exercises the "Before action:" line, which only renders when the
    // account had at least one status flag set prior to the scanner's action.
    await page.evaluate(async () => {
      await fetch('/api/scanner/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
        body: JSON.stringify({ silence_enabled: true, silence_threshold: 10 }),
      })
      await fetch('/api/scanner/run', { method: 'POST', headers: { 'x-requested-with': 'XMLHttpRequest' } })
    })

    await page.getByRole('button', { name: 'Action Log' }).click()
    const row = page.locator('tbody tr')
      .filter({ hasText: '@newjoiner' })
      .filter({ hasText: 'Silence/Limit' })
      .filter({ hasText: 'scanner (manual run)' })
      .first()
    await expect(row).toBeVisible({ timeout: 10_000 })
    await row.click()

    await page.getByRole('button', { name: 'Copy results' }).click()
    const clipboardText = await page.evaluate(() => navigator.clipboard.readText())
    expect(clipboardText).toContain('@newjoiner')
    expect(clipboardText).toContain('Before action: Pending')
  })

  test('shows a Silence/Limit entry for spambot after a manual admin action', async ({ page }) => {
    await loginToScanner(page)

    // Silence spambot via the mastodon proxy — this records a 'silenced admin'
    // entry in scanner_actions without triggering the scanner's reversal-detection
    // logic, making the test repeatable across DB-accumulating runs.
    await page.evaluate(async () => {
      await fetch('/api/admin/accounts/102/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
        body: JSON.stringify({ type: 'silence', username: 'spambot' }),
      })
    })

    await page.getByRole('button', { name: 'Action Log' }).click()
    await expect(page.getByRole('heading', { name: 'Action Log' })).toBeVisible()

    // The table may accumulate entries across test runs; scope to a row that
    // contains both @spambot and the Silence/Limit badge to avoid strict-mode
    // violations from historical entries.
    await expect(
      page.locator('tbody tr').filter({ hasText: '@spambot' }).filter({ hasText: 'Silence/Limit' }).first()
    ).toBeVisible({ timeout: 5_000 })
  })
})
