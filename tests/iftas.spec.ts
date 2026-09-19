// e2e tests for the IFTAS federation denylist feature: subscribing to a list,
// the review queue (approve/dismiss/reopen), auto-apply, conflict detection
// (an explicitly-allowed domain, and an "upgrade" conflict against an
// existing weaker block — including the PUT-based severity upgrade), and
// retractions (including the cross-list case where a domain drops off one
// subscribed list but is still active on another).
//
// The mock Mastodon server (tests/mock-mastodon.ts) serves each IFTAS list's
// CSV export (see IFTAS_CSV_BASE_URL in playwright.config.ts) and maintains
// stateful domain_blocks/domain_allows, including replicating Mastodon's own
// 422-on-duplicate-block behavior so the real recovery/upgrade code paths in
// iftas-sync.ts run over real HTTP, not just mocked unit tests.
//
// Each test uses its own dedicated IFTAS list id (there are 6 real ones) so
// tests never contend over the same list's cached state, and the app's own
// db persists across the whole e2e run (no per-test reset) the same way
// every other spec in this suite already assumes.

import { test, expect, type Page, type Locator, type APIRequestContext } from '@playwright/test'
import { MOCK_URL, resetMock, login as doLogin, waitForScannerOrDiagnose } from './helpers'

// Every test domain is namespaced with a run-unique suffix: the app's own db
// persists across repeated local invocations of `playwright test` (there's no
// per-run reset, matching every other spec in this suite), so a fixed domain
// name would, on a second local run, already have a resolved action from the
// first — e.g. "still pending" assertions would find nothing because it's
// already 'applied' from last time. A fresh name every run sidesteps that
// entirely instead of relying on remembering to wipe the e2e db by hand.
const RUN_ID = Math.random().toString(36).slice(2, 8)
function d(name: string): string {
  return `${name}-${RUN_ID}.example`
}

async function login(page: Page) {
  await doLogin(page)
  await waitForScannerOrDiagnose(page)
}

// Scoped to the IFTAS module's own container (found via its "IFTAS Denylists"
// header, walking up to the nearest ancestor card) rather than searching the
// whole page: FederationTab's separate Domain Blocks / Domain Allows sections
// render below it on the same page and list the instance's real live blocks,
// so once a domain IFTAS suggested is actually applied, its name shows up
// there too — an unscoped text locator would match both.
async function openIftasModule(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Federation' }).click()
  await expect(page.getByRole('heading', { name: 'Domain Blocks' })).toBeVisible({ timeout: 5_000 })
  await page.getByText('IFTAS Denylists').click()
  const panel = page.getByText('IFTAS Denylists').locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]')
  await expect(panel.getByRole('button', { name: 'Subscriptions' })).toBeVisible({ timeout: 5_000 })
  return panel
}

async function openReviewQueue(panel: Locator) {
  await panel.getByRole('button', { name: /Review Queue/ }).click()
}

// Scopes controls to one list's own card, found via its Toggle's aria-label
// ("<list name> subscription") — necessary since all 6 lists render the same
// "Check now" / auto-apply checkbox text on the same Subscriptions page.
function listCard(panel: Locator, listName: string) {
  return panel
    .getByRole('button', { name: `${listName} subscription` })
    .locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]')
}

// A review-queue row, found via its exact domain text — scoped the same way
// (nearest "rounded-xl" ancestor) so Approve/Dismiss/etc. only ever target
// the row for this specific domain, regardless of what else is in the queue.
function queueRow(panel: Locator, domain: string) {
  return panel
    .getByText(domain, { exact: true })
    .locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]')
}

async function subscribe(panel: Locator, listName: string, opts: { autoApply?: boolean } = {}) {
  const card = listCard(panel, listName)
  await card.getByRole('button', { name: `${listName} subscription` }).click()
  if (opts.autoApply) {
    await card.getByRole('checkbox', { name: /Auto-apply new entries/ }).check()
  }
}

async function checkNow(panel: Locator, listName: string) {
  await listCard(panel, listName).getByRole('button', { name: 'Check now' }).click()
}

// Forces a list's subscription to a known state via the real API before a
// test drives the toggle through the UI, so a test isn't at the mercy of
// whatever state a previous run of this same spec left behind (the app's db
// persists across the whole e2e run, same as every other spec here).
async function resetSubscription(request: APIRequestContext, listId: string) {
  const res = await request.put(`/api/iftas/subscriptions/${listId}`, {
    data: { enabled: false, auto_apply: false },
    headers: { 'x-requested-with': 'XMLHttpRequest' },
  })
  expect(res.ok()).toBe(true)
}

interface CsvRow {
  domain: string
  severity?: 'suspend' | 'silence' | 'noop'
  reject_media?: boolean
  reject_reports?: boolean
  comment?: string
  obfuscate?: boolean
}

function iftasCsv(rows: CsvRow[]): string {
  const lines = rows.map((r) => [
    r.domain,
    r.severity ?? 'suspend',
    r.reject_media ? 'TRUE' : 'FALSE',
    r.reject_reports ? 'TRUE' : 'FALSE',
    r.comment ?? '',
    r.obfuscate ? 'TRUE' : 'FALSE',
  ].join(','))
  return ['#domain,#severity,#reject_media,#reject_reports,#public_comment,#obfuscate', ...lines].join('\n')
}

async function seedIftasCsv(request: APIRequestContext, listId: string, rows: CsvRow[]) {
  const res = await request.post(`${MOCK_URL}/mock-control/iftas-csv/${listId}`, { data: { csv: iftasCsv(rows) } })
  expect(res.ok()).toBe(true)
}

async function seedMockBlocks(request: APIRequestContext, blocks: Array<{ domain: string; severity: string }>) {
  const res = await request.post(`${MOCK_URL}/mock-control/domain-blocks`, { data: blocks })
  expect(res.ok()).toBe(true)
}

async function seedMockAllows(request: APIRequestContext, allows: Array<{ domain: string }>) {
  const res = await request.post(`${MOCK_URL}/mock-control/domain-allows`, { data: allows })
  expect(res.ok()).toBe(true)
}

async function mockBlockFor(request: APIRequestContext, domain: string) {
  const res = await request.get(`${MOCK_URL}/api/v1/admin/domain_blocks`)
  const blocks = await res.json() as Array<{ domain: string; severity: string; id: string }>
  return blocks.find((b) => b.domain === domain) ?? null
}

test.describe('IFTAS denylists', () => {
  test.beforeEach(async ({ request }) => {
    await resetMock(request)
  })

  test('subscribing and checking now queues new entries; approve, dismiss, and reopen all work; the queue badge updates live', async ({ page }) => {
    await seedIftasCsv(page.request, 'dni', [
      { domain: d('approve-me'), severity: 'suspend', comment: 'iftas:spam', reject_media: true },
      { domain: d('dismiss-me'), severity: 'silence' },
    ])

    await login(page)
    await resetSubscription(page.request, 'dni')
    const panel = await openIftasModule(page)
    await subscribe(panel, 'DNI (Do Not Interact)')
    await checkNow(panel, 'DNI (Do Not Interact)')

    await openReviewQueue(panel)
    await expect(queueRow(panel, d('approve-me'))).toBeVisible({ timeout: 10_000 })
    const approveRow = queueRow(panel, d('approve-me'))
    await expect(approveRow.getByText('New', { exact: true })).toBeVisible()
    await expect(approveRow.getByText('Suspend', { exact: true })).toBeVisible()
    await expect(approveRow.getByText('from dni')).toBeVisible()
    await expect(approveRow.getByText('iftas:spam')).toBeVisible()

    const dismissRow = queueRow(panel, d('dismiss-me'))
    await expect(dismissRow.getByText('Silence', { exact: true })).toBeVisible()

    // Badge count is live over SSE — approving one item should decrement it
    // by exactly 1 without a reload. Checked as a delta against whatever the
    // count already was, not a predicted absolute value: 'dni' can carry
    // pending residue from other runs of this same spec (the app's db
    // persists locally — see the RUN_ID comment above) — e.g. a retraction
    // for a since-superseded domain from an earlier run refreshing this same
    // list — which has nothing to do with what this test itself is checking.
    const queueTab = panel.getByRole('button', { name: /Review Queue/ })
    const readCount = async () => parseInt((await queueTab.textContent())?.replace(/\D/g, '') || '0', 10)
    const countWithBothPending = await readCount()
    expect(countWithBothPending).toBeGreaterThanOrEqual(2)

    await approveRow.getByRole('button', { name: 'Approve & Block' }).click()
    await expect(queueRow(panel, d('approve-me'))).toHaveCount(0, { timeout: 10_000 })
    await expect.poll(readCount, { timeout: 5_000 }).toBe(countWithBothPending - 1)

    const applied = await mockBlockFor(page.request, d('approve-me'))
    expect(applied).toMatchObject({ domain: d('approve-me'), severity: 'suspend', reject_media: true })

    // Dismiss, then reopen from the Dismissed view.
    await dismissRow.getByRole('button', { name: 'Dismiss' }).click()
    await expect(queueRow(panel, d('dismiss-me'))).toHaveCount(0, { timeout: 10_000 })
    await expect.poll(readCount, { timeout: 5_000 }).toBe(countWithBothPending - 2)

    await panel.getByRole('button', { name: 'Dismissed' }).click()
    await expect(queueRow(panel, d('dismiss-me'))).toBeVisible({ timeout: 5_000 })
    await queueRow(panel, d('dismiss-me')).getByRole('button', { name: 'Re-open' }).click()
    await expect(queueRow(panel, d('dismiss-me'))).toHaveCount(0, { timeout: 5_000 })
    await panel.getByRole('button', { name: 'Pending' }).click()
    await expect(queueRow(panel, d('dismiss-me'))).toBeVisible({ timeout: 5_000 })

    // Clean up rather than leaving a permanently-pending item behind on
    // every run — dismissing here doesn't undermine the reopen assertion
    // above, which already ran and passed before this.
    await queueRow(panel, d('dismiss-me')).getByRole('button', { name: 'Dismiss' }).click()
    await expect(queueRow(panel, d('dismiss-me'))).toHaveCount(0, { timeout: 5_000 })
  })

  test('auto-apply mode blocks a new domain immediately, without it ever appearing in the pending queue', async ({ page }) => {
    await seedIftasCsv(page.request, 'aud', [{ domain: d('auto-applied'), severity: 'suspend' }])

    await login(page)
    await resetSubscription(page.request, 'aud')
    const panel = await openIftasModule(page)
    await subscribe(panel, 'AUD (Abandoned & Unmanaged Domains)', { autoApply: true })
    await checkNow(panel, 'AUD (Abandoned & Unmanaged Domains)')

    await expect.poll(async () => mockBlockFor(page.request, d('auto-applied')), { timeout: 10_000 }).toMatchObject({
      domain: d('auto-applied'), severity: 'suspend',
    })

    await openReviewQueue(panel)
    await expect(queueRow(panel, d('auto-applied'))).toHaveCount(0)

    const res = await page.request.get('/api/iftas/queue?status=applied')
    const { actions } = await res.json() as { actions: Array<{ domain: string; status: string }> }
    expect(actions.find((a) => a.domain === d('auto-applied'))).toMatchObject({ status: 'applied' })
  })

  test('conflicts: an explicitly-allowed domain is flagged but can still be approved; an upgrade conflict is resolved via a real severity upgrade', async ({ page }) => {
    await seedMockAllows(page.request, [{ domain: d('allowed') }])
    await seedMockBlocks(page.request, [{ domain: d('upgrade-me'), severity: 'silence' }])
    await seedIftasCsv(page.request, 'cariad_51', [
      { domain: d('allowed'), severity: 'suspend' },
      { domain: d('upgrade-me'), severity: 'suspend' },
    ])

    await login(page)
    await resetSubscription(page.request, 'cariad_51')
    let panel = await openIftasModule(page)
    await subscribe(panel, 'CARIAD 51%')
    await checkNow(panel, 'CARIAD 51%')

    await openReviewQueue(panel)
    const allowedRow = queueRow(panel, d('allowed'))
    await expect(allowedRow).toBeVisible({ timeout: 10_000 })
    await expect(allowedRow.getByText(/explicitly allowed/)).toBeVisible()

    const upgradeRow = queueRow(panel, d('upgrade-me'))
    await expect(upgradeRow.getByText(/Already blocked at "silence"/)).toBeVisible()

    // Mastodon doesn't itself prevent blocking an allow-listed domain — only
    // Fediponics's own suggestion logic treats it as a conflict worth a
    // human's attention — so approving it should succeed normally.
    await allowedRow.getByRole('button', { name: 'Approve & Block' }).click()
    await expect(queueRow(panel, d('allowed'))).toHaveCount(0, { timeout: 10_000 })
    expect(await mockBlockFor(page.request, d('allowed'))).toMatchObject({ severity: 'suspend' })

    // This is the real bug fix, exercised end to end: approving an "upgrade"
    // conflict must actually escalate the existing block via PUT, not
    // silently report success while leaving it unchanged (see
    // tryRecoverDuplicateBlock in iftas-sync.ts).
    await upgradeRow.getByRole('button', { name: 'Approve & Block' }).click()
    await expect(queueRow(panel, d('upgrade-me'))).toHaveCount(0, { timeout: 10_000 })
    expect(await mockBlockFor(page.request, d('upgrade-me'))).toMatchObject({ severity: 'suspend' })

    // And it must have stayed resolved after a reload — the original bug's
    // exact symptom was a false "success" that reverted on refresh.
    await page.reload()
    panel = await openIftasModule(page)
    await openReviewQueue(panel)
    await expect(queueRow(panel, d('upgrade-me'))).toHaveCount(0)
  })

  test('retractions: a domain no longer on the list is suggested for removal, but not if another subscribed list still lists it', async ({ page }) => {
    // Two harmless "padding" domains stay on CARIAD 66% throughout: dropping
    // straight from 4 domains to 2 keeps refreshIftasList's plausibility
    // guard happy (it refuses to apply a diff that looks like a broken fetch
    // rather than a real curation change when a list's active count would
    // drop by 50% or more — see assertPlausibleIftasFetch in iftas-fetch.ts).
    // Dropping the 2 real domains straight to 0 would trip that guard and
    // silently no-op instead of producing the retractions this test needs.
    await seedIftasCsv(page.request, 'cariad_66', [
      { domain: d('gone-everywhere'), severity: 'suspend' },
      { domain: d('gone-from-one-list'), severity: 'suspend' },
      { domain: d('padding-a'), severity: 'suspend' },
      { domain: d('padding-b'), severity: 'suspend' },
    ])
    await seedIftasCsv(page.request, 'cariad_80', [
      { domain: d('gone-from-one-list'), severity: 'suspend' },
    ])

    await login(page)
    await resetSubscription(page.request, 'cariad_66')
    await resetSubscription(page.request, 'cariad_80')
    const panel = await openIftasModule(page)
    await subscribe(panel, 'CARIAD 66%', { autoApply: true })
    await subscribe(panel, 'CARIAD 80%', { autoApply: true })
    await checkNow(panel, 'CARIAD 66%')
    await checkNow(panel, 'CARIAD 80%')

    await expect.poll(async () => mockBlockFor(page.request, d('gone-everywhere')), { timeout: 10_000 }).not.toBeNull()
    await expect.poll(async () => mockBlockFor(page.request, d('gone-from-one-list')), { timeout: 10_000 }).not.toBeNull()

    // Now both domains drop off CARIAD 66%'s export (padding domains stay,
    // see above). gone-from-one-list is still on CARIAD 80%, which this
    // instance also subscribes to.
    await seedIftasCsv(page.request, 'cariad_66', [
      { domain: d('padding-a'), severity: 'suspend' },
      { domain: d('padding-b'), severity: 'suspend' },
    ])
    await checkNow(panel, 'CARIAD 66%')

    await openReviewQueue(panel)
    await expect(queueRow(panel, d('gone-everywhere'))).toBeVisible({ timeout: 10_000 })
    await expect(queueRow(panel, d('gone-everywhere')).getByText('No longer listed')).toBeVisible()

    // Give the (correctly absent) retraction a moment it would need to
    // appear if the cross-list check were broken, then assert it never does.
    await page.waitForTimeout(1_000)
    await expect(queueRow(panel, d('gone-from-one-list'))).toHaveCount(0)

    await queueRow(panel, d('gone-everywhere')).getByRole('button', { name: 'Remove Block' }).click()
    await expect(queueRow(panel, d('gone-everywhere'))).toHaveCount(0, { timeout: 10_000 })
    expect(await mockBlockFor(page.request, d('gone-everywhere'))).toBeNull()
  })
})
