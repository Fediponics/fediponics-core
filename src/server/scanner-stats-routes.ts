// Read-only scanner statistics + stored scan-result endpoints, split out of
// scanner-routes.ts. Mounted by that router at the same base path
// (/api/scanner), so these stay per-instance Mastodon admin/moderator routes —
// see the audience note at the top of scanner-routes.ts.
import { Router, Request, Response } from 'express'
import { getScannerStats, getScannerStatsHistory, getScannerStatsByDay, getScannerStatsByMonth, getAppScannerReasonCounts, getAccountScanResults, getAccountScanResult, deleteAccountScanResult, countPendingReviewLogResults } from './db/index.js'

const router = Router()

// GET /api/scanner/stats
router.get('/stats', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  res.json(getScannerStats(instanceId))
})

// GET /api/scanner/stats/action-counts?year=&month=&sort=count|points — scoring-signal
// breakdown for this instance's actioned accounts, optionally scoped to a month/year.
router.get('/stats/action-counts', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const yearRaw = parseInt(String(req.query.year), 10)
  const monthRaw = parseInt(String(req.query.month), 10)
  const year = Number.isInteger(yearRaw) && yearRaw >= 2000 && yearRaw <= 3000 ? yearRaw : undefined
  const month = year != null && Number.isInteger(monthRaw) && monthRaw >= 1 && monthRaw <= 12 ? monthRaw : undefined
  const sort = req.query.sort === 'points' ? 'points' : 'count'
  try {
    res.json(getAppScannerReasonCounts(instanceId, { year, month, sort }))
  } catch (err) {
    console.error('[action-counts]', err)
    res.status(500).json({ error: 'Failed to compute reason counts' })
  }
})

// GET /api/scanner/stats/history?groupBy=month|year
router.get('/stats/history', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const groupBy = req.query.groupBy === 'year' ? 'year' : 'month'
  res.json(getScannerStatsHistory(instanceId, groupBy))
})

// GET /api/scanner/stats/monthly?year=2026
router.get('/stats/monthly', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const year = parseInt(String(req.query.year ?? new Date().getFullYear()), 10)
  if (isNaN(year)) { res.status(400).json({ error: 'Invalid year' }); return }
  res.json(getScannerStatsByMonth(instanceId, year))
})

// GET /api/scanner/stats/daily?year=2026&month=5
router.get('/stats/daily', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const now = new Date()
  const year = parseInt(String(req.query.year ?? now.getFullYear()), 10)
  const month = parseInt(String(req.query.month ?? now.getMonth() + 1), 10)
  if (isNaN(year) || isNaN(month) || month < 1 || month > 12) {
    res.status(400).json({ error: 'Invalid year or month' })
    return
  }
  res.json(getScannerStatsByDay(instanceId, year, month))
})

// GET /api/scanner/scan-results — latest stored per-account results. The
// scanner overwrites these on every successful full run, so this returns the
// snapshot from the most recent completed scan only.
router.get('/scan-results', async (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  res.json(await getAccountScanResults(instanceId))
})

// GET /api/scanner/scan-results/pending-count — Review Log signups awaiting
// approval, for the sidebar badge. Registered before /:accountId.
router.get('/scan-results/pending-count', async (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  res.json({ count: await countPendingReviewLogResults(instanceId) })
})

// GET /api/scanner/scan-results/:accountId — single account's latest result,
// or null if the account wasn't in the most recent scan. Used by the account
// detail page to surface scoring reasons.
router.get('/scan-results/:accountId', async (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const accountId = String(req.params.accountId)
  res.json(await getAccountScanResult(instanceId, accountId))
})

// DELETE /api/scanner/scan-results/:accountId — drop a single row. Used after
// a Reject from the panel so the deleted Mastodon account doesn't reappear
// on the next page reload (the next scan would prune it anyway).
router.delete('/scan-results/:accountId', async (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const accountId = String(req.params.accountId)
  const removed = await deleteAccountScanResult(instanceId, accountId)
  res.json({ ok: true, removed })
})

export default router
