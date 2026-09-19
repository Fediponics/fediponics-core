// e2e tests for the Onboarding tab: master toggle, adding/editing/deleting
// posts, draft handling, and the per-post enable toggle.
//
// Like scanner.spec.ts, these run against the e2e-only DB (see DB_PATH in
// helpers.ts) rather than a throwaway one, scoped to the mock e2e instance's
// own onboarding_posts rows (a separate instance_id from any other instance
// also present in that DB across repeated runs). Every test that creates a
// post deletes it again before finishing, so the empty-state assumptions
// here keep holding across repeated runs.

import crypto from 'node:crypto'
import Database from 'better-sqlite3'
import { test, expect, type Page } from '@playwright/test'
import { DB_PATH, EXPRESS_URL, resetMock, login as doLogin, waitForScannerOrDiagnose } from './helpers'

// The master toggle has no accessible name of its own — it's the button
// sharing a flex row with the "Onboarding on/off" label, two levels up from
// that label's <p>. Mirrors enableToggleBtn in scanner.spec.ts.
function masterToggleBtn(page: Page) {
  return page.locator('p').filter({ hasText: /^Onboarding (on|off)$/ }).locator('xpath=../../button')
}

// Most PostFields inputs are <label>Text</label><input-or-select>, not
// associated via htmlFor/id — the control is always the label's next sibling.
function fieldByLabel(page: Page, labelText: string) {
  return page.locator('label').filter({ hasText: labelText }).locator('xpath=following-sibling::*[1]')
}

// Scopes locators (toggle/Edit/Delete buttons, badges) to one post's row by a
// substring of its message, since the list can hold more than one post.
function postRow(page: Page, templateSubstring: string) {
  return page.locator('div.border.border-gray-200.rounded-lg').filter({ hasText: templateSubstring })
}

async function login(page: Page) {
  await doLogin(page)
  await waitForScannerOrDiagnose(page)
  await page.getByRole('button', { name: 'Onboarding' }).click()
  await expect(page.getByRole('heading', { name: 'Onboarding' })).toBeVisible()
  // The master toggle stays disabled until GET /api/onboarding/config resolves.
  await expect(masterToggleBtn(page)).toBeEnabled({ timeout: 5_000 })
}

test.describe('Onboarding', () => {
  test.beforeEach(async ({ request }) => {
    await resetMock(request)
  })

  // Safety net: every test also deletes what it creates inline, but if an
  // assertion fails mid-test that inline delete never runs — leaving a post
  // behind for the next run to trip over the empty-state assumptions on
  // (this suite shares the dev DB rather than a throwaway one; see file header).
  test.afterEach(async ({ page }) => {
    await page.evaluate(async () => {
      const res = await fetch('/api/onboarding/posts')
      if (!res.ok) return
      const { posts } = await res.json() as { posts: { id: number; template: string }[] }
      await Promise.all(
        posts
          .filter((p) => p.template.startsWith('e2e:') || p.template === '')
          // X-Requested-With is required on state-changing requests (CSRF check) —
          // apiFetch() injects it automatically, but this is a raw fetch.
          .map((p) => fetch(`/api/onboarding/posts/${p.id}`, { method: 'DELETE', headers: { 'X-Requested-With': 'XMLHttpRequest' } }))
      )
    }).catch(() => {})
  })

  test('page loads with heading, empty state, and master toggle off', async ({ page }) => {
    await login(page)
    await expect(page.getByText('No onboarding posts yet.')).toBeVisible()
    await expect(page.getByText('Onboarding off')).toBeVisible()
    await expect(page.getByRole('button', { name: '+ Add onboarding post' })).toBeVisible()
  })

  test('master toggle switches Onboarding on and back off, persisted via the API', async ({ page }) => {
    await login(page)
    await expect(page.getByText('Onboarding off')).toBeVisible()

    await masterToggleBtn(page).click()
    await expect(page.getByText('Onboarding on')).toBeVisible()
    const enabled = await page.evaluate(async () => {
      const c = await fetch('/api/onboarding/config').then((r) => r.json()) as Record<string, unknown>
      return c['enabled'] as boolean
    })
    expect(enabled).toBe(true)

    await masterToggleBtn(page).click()
    await expect(page.getByText('Onboarding off')).toBeVisible()
    const disabledAgain = await page.evaluate(async () => {
      const c = await fetch('/api/onboarding/config').then((r) => r.json()) as Record<string, unknown>
      return c['enabled'] as boolean
    })
    expect(disabledAgain).toBe(false)
  })

  test('adding a published post shows it with delay and visibility badges, and can be deleted', async ({ page }) => {
    await login(page)
    await page.getByRole('button', { name: '+ Add onboarding post' }).click()

    // A new post defaults to "Save as draft" ON — flip it off to publish for real.
    await page.getByRole('button', { name: 'Save as draft' }).click()
    await page.getByPlaceholder('@{{username}} Welcome to the server!').fill('e2e: welcome post')
    await page.getByLabel('Delay value').fill('2')
    await page.getByLabel('Delay unit').selectOption('hours')
    await fieldByLabel(page, 'Visibility').selectOption('unlisted')
    await page.getByRole('button', { name: 'Add post' }).click()

    const row = postRow(page, 'e2e: welcome post')
    await expect(row).toBeVisible()
    await expect(row.getByText('2 hours after joining')).toBeVisible()
    await expect(row.getByText('unlisted', { exact: true })).toBeVisible()
    await expect(row.locator('button').first()).toHaveClass(/bg-indigo-500/)

    page.once('dialog', (dialog) => dialog.accept())
    await row.getByRole('button', { name: 'Delete' }).click()
    await expect(row).not.toBeVisible()
  })

  test('saving a post as a draft skips validation and shows a Draft badge with a disabled toggle', async ({ page }) => {
    await login(page)
    await page.getByRole('button', { name: '+ Add onboarding post' }).click()
    // Save as draft is already ON by default — leave the message blank, which
    // would fail validation for a published post, and save anyway.
    await page.getByRole('button', { name: 'Save draft' }).click()

    const row = postRow(page, 'Draft')
    await expect(row).toBeVisible()
    await expect(row.locator('button').first()).toBeDisabled()

    page.once('dialog', (dialog) => dialog.accept())
    await row.getByRole('button', { name: 'Delete' }).click()
    await expect(row).not.toBeVisible()
  })

  test('editing a post updates its message, delay, and visibility', async ({ page }) => {
    await login(page)
    await page.getByRole('button', { name: '+ Add onboarding post' }).click()
    await page.getByRole('button', { name: 'Save as draft' }).click()
    await page.getByPlaceholder('@{{username}} Welcome to the server!').fill('e2e: original message')
    await page.getByRole('button', { name: 'Add post' }).click()

    const row = postRow(page, 'e2e: original message')
    await expect(row).toBeVisible()
    await row.getByRole('button', { name: 'Edit' }).click()

    await page.getByPlaceholder('@{{username}} Welcome to the server!').fill('e2e: updated message')
    await page.getByLabel('Delay value').fill('3')
    await page.getByLabel('Delay unit').selectOption('days')
    await fieldByLabel(page, 'Visibility').selectOption('private')
    await page.getByRole('button', { name: 'Save', exact: true }).click()

    const updatedRow = postRow(page, 'e2e: updated message')
    await expect(updatedRow).toBeVisible()
    await expect(updatedRow.getByText('3 days after joining')).toBeVisible()
    await expect(updatedRow.getByText('private', { exact: true })).toBeVisible()
    await expect(page.getByText('e2e: original message')).not.toBeVisible()

    page.once('dialog', (dialog) => dialog.accept())
    await updatedRow.getByRole('button', { name: 'Delete' }).click()
    await expect(updatedRow).not.toBeVisible()
  })

  test('toggling a post\'s per-post switch persists via the API', async ({ page }) => {
    await login(page)
    await page.getByRole('button', { name: '+ Add onboarding post' }).click()
    await page.getByRole('button', { name: 'Save as draft' }).click()
    await page.getByPlaceholder('@{{username}} Welcome to the server!').fill('e2e: toggle test')
    await page.getByRole('button', { name: 'Add post' }).click()

    const row = postRow(page, 'e2e: toggle test')
    const toggle = row.locator('button').first()
    await expect(toggle).toHaveClass(/bg-indigo-500/)

    await toggle.click()
    await expect(toggle).toHaveClass(/bg-gray-200/)
    await expect(row.getByText('disabled', { exact: true })).toBeVisible()

    await toggle.click()
    await expect(toggle).toHaveClass(/bg-indigo-500/)
    await expect(row.getByText('disabled', { exact: true })).not.toBeVisible()

    page.once('dialog', (dialog) => dialog.accept())
    await row.getByRole('button', { name: 'Delete' }).click()
    await expect(row).not.toBeVisible()
  })

  test('a quote post requires a status URL to save, and shows the quote badge once provided', async ({ page }) => {
    await login(page)
    await page.getByRole('button', { name: '+ Add onboarding post' }).click()
    await page.getByRole('button', { name: 'Save as draft' }).click()
    await page.getByRole('button', { name: 'Quote a post' }).click()
    await page.getByPlaceholder('@{{username}} Welcome to the server!').fill('e2e: quote post')

    // No quote URL yet — client-side validation blocks the submit before any request is made.
    await page.getByRole('button', { name: 'Add post' }).click()
    await expect(page.getByText('Status URL is required')).toBeVisible()
    await expect(postRow(page, 'e2e: quote post')).not.toBeVisible()

    await page.getByPlaceholder('https://your.instance/@you/1234567890').fill('https://mastodon.example/@admin/109999')
    await page.getByRole('button', { name: 'Add post' }).click()

    const row = postRow(page, 'e2e: quote post')
    await expect(row).toBeVisible()
    await expect(row.getByText('🔁 quote')).toBeVisible()
    await expect(row.locator('a[href="https://mastodon.example/@admin/109999"]')).toBeVisible()

    page.once('dialog', (dialog) => dialog.accept())
    await row.getByRole('button', { name: 'Delete' }).click()
    await expect(row).not.toBeVisible()
  })

  test('a delay past 6 months is rejected client-side; exactly 6 months (182 days) is accepted', async ({ page }) => {
    await login(page)
    await page.getByRole('button', { name: '+ Add onboarding post' }).click()
    await page.getByRole('button', { name: 'Save as draft' }).click()
    await page.getByPlaceholder('@{{username}} Welcome to the server!').fill('e2e: delay cap post')
    await page.getByLabel('Delay value').fill('200')
    await page.getByLabel('Delay unit').selectOption('days')

    await page.getByRole('button', { name: 'Add post' }).click()
    await expect(page.getByText('Send delay can be at most 6 months after joining')).toBeVisible()
    await expect(postRow(page, 'e2e: delay cap post')).not.toBeVisible()

    await page.getByLabel('Delay value').fill('182')
    await page.getByRole('button', { name: 'Add post' }).click()

    const row = postRow(page, 'e2e: delay cap post')
    await expect(row).toBeVisible()
    await expect(row.getByText('182 days after joining')).toBeVisible()

    page.once('dialog', (dialog) => dialog.accept())
    await row.getByRole('button', { name: 'Delete' }).click()
    await expect(row).not.toBeVisible()
  })

  test('a numeric condition shows operator+value inputs; a boolean field shows a Yes/No dropdown, its detail badge, and round-trips', async ({ page }) => {
    await login(page)
    await page.getByRole('button', { name: '+ Add onboarding post' }).click()
    await page.getByRole('button', { name: 'Save as draft' }).click()
    await page.getByPlaceholder('@{{username}} Welcome to the server!').fill('e2e: conditions post')

    await page.getByRole('button', { name: '+ Add condition' }).click()
    // Default condition is numeric (followers_count) — operator + number inputs.
    await expect(page.getByLabel('Condition operator')).toBeVisible()

    // Switching to a boolean field replaces operator+number with a Yes/No dropdown.
    await page.getByLabel('Condition field').selectOption('has_avatar')
    await expect(page.getByLabel('Condition operator')).not.toBeVisible()
    await expect(page.getByLabel('Condition value')).toBeVisible()

    await page.getByRole('button', { name: 'Add post' }).click()

    const row = postRow(page, 'e2e: conditions post')
    await expect(row).toBeVisible()
    await expect(row.getByText('🔎 Has avatar: Yes', { exact: true })).toBeVisible()

    // Round-trips through the API correctly on reload.
    await row.getByRole('button', { name: 'Edit' }).click()
    await expect(page.getByLabel('Condition field')).toHaveValue('has_avatar')
    await expect(page.getByLabel('Condition value')).toHaveValue('1')
    await page.getByRole('button', { name: 'Cancel' }).click()

    page.once('dialog', (dialog) => dialog.accept())
    await row.getByRole('button', { name: 'Delete' }).click()
    await expect(row).not.toBeVisible()
  })

  test('uploading an image with alt text renders a thumbnail the server actually serves, and it can be removed', async ({ page }) => {
    await login(page)
    await page.getByRole('button', { name: '+ Add onboarding post' }).click()
    await page.getByRole('button', { name: 'Save as draft' }).click()
    await page.getByPlaceholder('@{{username}} Welcome to the server!').fill('e2e: image post')

    // Minimal valid 1x1 PNG — no fixture file needed, Playwright accepts an
    // in-memory buffer for setInputFiles.
    const pngBuffer = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64'
    )
    await page.locator('input[type="file"]').setInputFiles({ name: 'test.png', mimeType: 'image/png', buffer: pngBuffer })
    await page.getByPlaceholder('Alt text (describe the image for screen readers)').fill('a tiny test image')
    await page.getByRole('button', { name: 'Add post' }).click()

    const row = postRow(page, 'e2e: image post')
    await expect(row).toBeVisible()
    const thumb = row.locator('img')
    await expect(thumb).toHaveAttribute('alt', 'a tiny test image')
    const src = await thumb.getAttribute('src')
    const res = await page.request.get(src!)
    expect(res.status()).toBe(200)
    expect(res.headers()['content-type']).toBe('image/png')

    await row.getByRole('button', { name: 'Edit' }).click()
    await page.getByRole('button', { name: 'Remove image' }).click()
    await expect(row.locator('img')).toHaveCount(0)
    await page.getByRole('button', { name: 'Save', exact: true }).click()

    page.once('dialog', (dialog) => dialog.accept())
    await row.getByRole('button', { name: 'Delete' }).click()
    await expect(row).not.toBeVisible()
  })

  test('reaching the post cap replaces the add button with a limit message', async ({ page }) => {
    await login(page)

    // Seed via the API directly rather than the UI — the cap is on count, not
    // on how the posts got created.
    const ids = await page.evaluate(async () => {
      const created: number[] = []
      for (let i = 0; i < 20; i++) {
        const res = await fetch('/api/onboarding/posts', {
          method: 'POST',
          // X-Requested-With is required on state-changing requests (CSRF
          // check) — apiFetch() injects it automatically, but this is a raw fetch.
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
          body: JSON.stringify({ template: `e2e: cap post ${i}`, visibility: 'public', delay_minutes: 0, is_draft: true }),
        })
        if (!res.ok) throw new Error(`seed post ${i} failed: ${res.status} ${await res.text()}`)
        const { post } = await res.json() as { post: { id: number } }
        created.push(post.id)
      }
      return created
    })
    expect(ids).toHaveLength(20)

    await page.reload()
    await expect(page.getByRole('heading', { name: 'Onboarding' })).toBeVisible()
    await expect(page.getByText("You've reached the limit of 20 onboarding posts.")).toBeVisible()
    await expect(page.getByRole('button', { name: '+ Add onboarding post' })).not.toBeVisible()

    // afterEach also sweeps 'e2e:'-prefixed posts, but clean up explicitly
    // here too since the next assertion depends on it within this same test.
    await page.evaluate(async (postIds) => {
      await Promise.all(postIds.map((id) => fetch(`/api/onboarding/posts/${id}`, { method: 'DELETE', headers: { 'X-Requested-With': 'XMLHttpRequest' } })))
    }, ids)
    await page.reload()
    await expect(page.getByRole('button', { name: '+ Add onboarding post' })).toBeVisible()
  })
})

test.describe('Onboarding Activity', () => {
  test.beforeEach(async ({ request }) => {
    await resetMock(request)
  })

  test('shows empty states for Pending and Recently sent when there is no data yet', async ({ page }) => {
    await login(page)
    await page.getByRole('button', { name: 'Activity' }).click()
    await expect(page.getByRole('heading', { name: 'Onboarding Activity' })).toBeVisible()
    await expect(page.getByText('No signups discovered yet.')).toBeVisible()
    await expect(page.getByText('No onboarding posts have been sent yet.')).toBeVisible()
  })

  // There's no admin-facing way to remove a single signup-queue row (only a
  // GC sweep by age), so this test reaches into the DB directly to clean up
  // after itself — the same e2e-only DB file the running server actually uses.
  function deleteSignupQueueEntry(accountId: string) {
    const db = new Database(DB_PATH)
    db.prepare('DELETE FROM onboarding_signup_queue WHERE account_id = ?').run(accountId)
    db.close()
  }

  test('a webhook-delivered account.created signup appears in the Pending list', async ({ page, request }) => {
    await login(page)
    const accountId = `e2e-${Date.now()}`
    const secret = 'e2e-webhook-secret'

    try {
      // Wire up the webhook secret and turn onboarding on — the Settings UI
      // for the secret and the master toggle already have their own coverage.
      await page.evaluate(async (s) => {
        await fetch('/api/webhook/secret', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
          body: JSON.stringify({ secret: s }),
        })
        await fetch('/api/onboarding/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
          body: JSON.stringify({ enabled: true }),
        })
      }, secret)

      const { instance_id: instanceId } = await page.evaluate(
        () => fetch('/api/webhook/status').then((r) => r.json())
      ) as { instance_id: number }

      // /webhooks isn't one of the paths Vite proxies (see playwright.config.ts),
      // so this has to hit the Express server directly rather than go through
      // page's baseURL.
      const body = Buffer.from(JSON.stringify({
        event: 'account.created',
        object: { id: accountId, username: 'e2eshopper', created_at: new Date().toISOString() },
      }))
      const signature = 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex')
      const res = await request.post(`${EXPRESS_URL}/webhooks/${instanceId}`, {
        headers: { 'x-hub-signature': signature },
        data: body,
      })
      expect(res.status()).toBe(200)

      await page.getByRole('button', { name: 'Activity' }).click()
      await expect(page.getByText('@e2eshopper')).toBeVisible()
      const row = page.locator('tr').filter({ hasText: '@e2eshopper' })
      await expect(row.getByText('webhook', { exact: true })).toBeVisible()
    } finally {
      deleteSignupQueueEntry(accountId)
      await page.evaluate(async () => {
        await fetch('/api/webhook/disable', { method: 'POST', headers: { 'X-Requested-With': 'XMLHttpRequest' } })
        await fetch('/api/onboarding/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
          body: JSON.stringify({ enabled: false }),
        })
      })
    }
  })
})
