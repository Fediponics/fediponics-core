// e2e tests for the Review Log tab: populated after a real scan, row expansion
// reveals manual action buttons, and a Silence action removes the entry and
// navigates to the account detail page.
//
// With default scanner config (silence_threshold=70) both mock accounts score
// below the threshold, so predicted_action === 'none' for both and both appear
// in the review log.

import { test, expect, type Page } from '@playwright/test'
import { resetMock, login, waitForScannerOrDiagnose } from './helpers'

async function loginToScanner(page: Page) {
  await login(page)
  await waitForScannerOrDiagnose(page)
  await expect(page.getByText('Automatic scanning', { exact: true })).toBeVisible({ timeout: 5_000 })
}

async function runScanAndWait(page: Page) {
  await page.getByRole('button', { name: '▶ Run now' }).click()
  await expect(page.getByText(/Last scan:.*checked/)).toBeVisible({ timeout: 15_000 })
}

test.describe('Review Log', () => {
  test.beforeEach(async ({ request }) => {
    await resetMock(request)
  })

  test('populates with both mock accounts after a real scan', async ({ page }) => {
    await loginToScanner(page)
    await runScanAndWait(page)

    await page.getByRole('button', { name: 'Review Log' }).click()
    await expect(page.getByRole('heading', { name: 'Review Log' })).toBeVisible()

    // Both accounts score below the default silence threshold of 70 so
    // predicted_action === 'none' and both appear in the review log table.
    await expect(page.getByText('@alice')).toBeVisible({ timeout: 5_000 })
    await expect(page.getByText('@spambot')).toBeVisible({ timeout: 5_000 })
  })

  test('expanding a row reveals Silence, Freeze and Suspend action buttons', async ({ page }) => {
    await loginToScanner(page)
    await runScanAndWait(page)

    await page.getByRole('button', { name: 'Review Log' }).click()
    await expect(page.getByText('@alice')).toBeVisible({ timeout: 5_000 })

    // Click the row to expand the detail panel
    await page.getByText('@alice').click()

    await expect(page.getByRole('button', { name: 'Silence' }).first()).toBeVisible()
    await expect(page.getByRole('button', { name: 'Freeze' }).first()).toBeVisible()
    await expect(page.getByRole('button', { name: 'Suspend' }).first()).toBeVisible()
  })

  test('Copy results button copies a markdown summary of the account to the clipboard', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await loginToScanner(page)
    await runScanAndWait(page)

    await page.getByRole('button', { name: 'Review Log' }).click()
    await expect(page.getByText('@alice')).toBeVisible({ timeout: 5_000 })

    await page.getByText('@alice').click()
    const copyBtn = page.getByRole('button', { name: 'Copy results' })
    await copyBtn.click()
    await expect(copyBtn).toHaveAttribute('title', 'Copied!')

    const clipboardText = await page.evaluate(() => navigator.clipboard.readText())
    expect(clipboardText).toContain('@alice')
    expect(clipboardText).toMatch(/score \d+/)
  })

  test('clicking Copy results does not collapse the row', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await loginToScanner(page)
    await runScanAndWait(page)

    await page.getByRole('button', { name: 'Review Log' }).click()
    await expect(page.getByText('@alice')).toBeVisible({ timeout: 5_000 })
    await page.getByText('@alice').click()

    const profileLink = page.getByRole('link', { name: 'View full account profile →' })
    await expect(profileLink).toBeVisible()
    await page.getByRole('button', { name: 'Copy results' }).click()
    await expect(profileLink).toBeVisible()
  })

  test('invite request text is visible on the row without expanding', async ({ page }) => {
    await loginToScanner(page)
    await runScanAndWait(page)

    await page.getByRole('button', { name: 'Review Log' }).click()
    await expect(page.getByText('@newjoiner')).toBeVisible({ timeout: 5_000 })

    await expect(page.getByText('I am a researcher interested in distributed social networks and federated platforms.')).toBeVisible()
  })

  test('manual Silence action navigates to the account detail page', async ({ page }) => {
    await loginToScanner(page)
    await runScanAndWait(page)

    await page.getByRole('button', { name: 'Review Log' }).click()
    await expect(page.getByText('@alice')).toBeVisible({ timeout: 5_000 })

    // Expand alice's row
    await page.getByText('@alice').click()

    // Confirmed in the action modal before calling the Mastodon action API.
    await page.getByRole('button', { name: 'Silence' }).first().click()
    await page.getByRole('dialog').getByRole('button', { name: 'Limit account' }).click()

    // On success the tab removes the entry and navigates to the account detail page.
    await expect(page).toHaveURL(/\/accounts\/101/, { timeout: 5_000 })
  })
})
