// e2e tests for sidebar tab navigation. After login, clicking each instance tab
// and the Settings tab should render its section heading without errors.
// Depends on the mock Mastodon server returning empty arrays for domain-blocks,
// email-blocks, ip-blocks, and reports so those tabs reach a clean empty state
// rather than an error state.

import { test, expect } from '@playwright/test'
import { resetMock, loginAndWaitForScanner } from './helpers'

test.describe('Tab navigation', () => {
  test.beforeEach(async ({ request }) => {
    await resetMock(request)
  })

  test('all instance tabs render their section heading', async ({ page }) => {
    await loginAndWaitForScanner(page)

    // [sidebar button label, expected heading text]. Blocks opens on Domains;
    // its other sections are sidebar buttons only while it's open.
    const tabs: Array<[string, string]> = [
      ['Review Log',    'Review Log'],
      ['Action Log',    'Action Log'],
      ['Stats',         'Scanner Statistics'],
      ['Accounts',      'Accounts'],
      ['Blocks',        'Domain Blocks'],
      ['Email domains', 'Email Domain Blocks'],
      ['IP addresses',  'IP Blocks'],
      ['Reports',       'Reports'],
      ['Settings',      'Settings'],
    ]

    for (const [label, heading] of tabs) {
      await page.getByRole('button', { name: label }).click()
      await expect(page.getByRole('heading', { name: heading })).toBeVisible({ timeout: 5_000 })
    }
  })

  // Onboarding used to be gated to Fediponics staff (app_role owner/admin);
  // that gate is removed, so a plain Mastodon admin/moderator login (this
  // file's login(), which never gets an elevated app_role) sees it like any
  // other instance tab. Its Activity sub-tab only renders once Onboarding is
  // the active tab (see DashboardSidebar.tsx), so it's checked as a separate
  // step rather than folded into the flat tabs list above.
  //
  // Scoped to the sidebar nav landmark rather than the page as a whole: every
  // sidebar button's accessible name is "<icon> <label>" (e.g. "👋 Onboarding"),
  // so an unscoped exact match on the bare label never resolves, and a
  // substring match on "Activity" alone would also hit the Bot Scanner tab's
  // unrelated "Activity & timing signals" button, which lives outside the nav.
  test('Onboarding and its Activity sub-tab are visible for a regular Mastodon admin', async ({ page }) => {
    await loginAndWaitForScanner(page)
    const nav = page.getByRole('navigation')

    await nav.getByRole('button', { name: 'Onboarding' }).click()
    await expect(page.getByRole('heading', { name: 'Onboarding' })).toBeVisible()

    await nav.getByRole('button', { name: 'Activity' }).click()
    await expect(page.getByRole('heading', { name: 'Onboarding Activity' })).toBeVisible()
  })
})
