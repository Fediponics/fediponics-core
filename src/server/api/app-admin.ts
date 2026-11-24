import { Router, Request, Response } from 'express'
import {
  getHomeSignupMode, setHomeSignupMode,
  getIpqsCacheStats, purgeIpqsCache, setAppSetting, IPQS_CACHE_DEFAULTS,
  listInstances,
  getAppScannerStats, getAppScannerStatsByDay, getAppScannerStatsByMonth, getAppScannerStatsHistory,
  getAppScannerReasonCounts,
  getDomainRdapCacheStats, purgeDomainRdapCache, purgeDomainRdapCacheMisses,
  getSfsCacheStats, purgeSfsCache, SFS_CACHE_DEFAULTS,
} from '../db/index.js'
import { getAppSetting } from '../db/app-settings.js'
import { REPUTATION_CACHE_MAX_TTL_DAYS } from '../db/hashed-value-cache.js'
import { requireAppAdminOrOwner } from '../auth-roles.js'
import { timelineScanHealths } from '../timeline-scan/runnable.js'
import { listSwitchedOnConfigs } from '../db/timeline-scan.js'
import { isStreamRunning } from '../../shared/timeline-scan-status.js'
import { CORE_SIGNUP_MODES } from '../../shared/signup-modes.js'

// PUT handler for a reputation cache's TTL and row cap, stored as
// `${prefix}_ttl_days` / `${prefix}_${rowsKey}` app settings. Both are
// checked before either is written.
function cacheSettingsHandler(prefix: string, rowsKey: string, defaults: object, getStats: () => Promise<object>) {
  const limits: [key: string, min: number, max: number][] = [['ttl_days', 1, REPUTATION_CACHE_MAX_TTL_DAYS], [rowsKey, 100, 50000]]
  return async (req: Request, res: Response) => {
    if (!requireAppAdminOrOwner(req, res)) return
    const body = req.body as Record<string, unknown>
    const updates: [string, number][] = []
    for (const [key, min, max] of limits) {
      if (body[key] === undefined) continue
      const v = Number(body[key])
      if (!Number.isInteger(v) || v < min || v > max) { res.status(400).json({ error: `${key} must be ${min}–${max}` }); return }
      updates.push([key, v])
    }
    for (const [key, v] of updates) setAppSetting(`${prefix}_${key}`, String(v))
    res.json({ ok: true, defaults, ...await getStats() })
  }
}

export function createAppAdminRouter(extraSignupModes: string[] = []): Router {
  const router = Router()
  const allowedSignupModes = [...CORE_SIGNUP_MODES, ...extraSignupModes]
  
  // --- App settings ---
  router.get('/app/settings', (req: Request, res: Response) => {
    if (!requireAppAdminOrOwner(req, res)) return
    res.json({
      signup_mode: getHomeSignupMode(),
      bot_scanner_disabled: getAppSetting('bot_scanner_disabled') === 'true',
      bot_scanner_disabled_message: getAppSetting('bot_scanner_disabled_message') ?? '',
    })
  })
  
  router.put('/app/settings', (req: Request, res: Response) => {
    if (!requireAppAdminOrOwner(req, res)) return
    const { signup_mode, bot_scanner_disabled, bot_scanner_disabled_message } = req.body as {
      signup_mode?: string
      bot_scanner_disabled?: unknown
      bot_scanner_disabled_message?: unknown
    }
    if (signup_mode !== undefined) {
      if (!allowedSignupModes.includes(signup_mode)) {
        res.status(400).json({ error: `signup_mode must be one of: ${allowedSignupModes.join(', ')}` })
        return
      }
      setHomeSignupMode(signup_mode)
    }
    if (bot_scanner_disabled !== undefined) {
      setAppSetting('bot_scanner_disabled', bot_scanner_disabled ? 'true' : 'false')
    }
    if (bot_scanner_disabled_message !== undefined) {
      if (typeof bot_scanner_disabled_message !== 'string') {
        res.status(400).json({ error: 'bot_scanner_disabled_message must be a string' })
        return
      }
      setAppSetting('bot_scanner_disabled_message', bot_scanner_disabled_message.slice(0, 500))
    }
    res.json({
      ok: true,
      signup_mode: getHomeSignupMode(),
      bot_scanner_disabled: getAppSetting('bot_scanner_disabled') === 'true',
      bot_scanner_disabled_message: getAppSetting('bot_scanner_disabled_message') ?? '',
    })
  })
  
  // Public scanner notice — any authenticated session can read this
  router.get('/app/scanner-notice', (_req: Request, res: Response) => {
    res.json({
      disabled: getAppSetting('bot_scanner_disabled') === 'true',
      message: getAppSetting('bot_scanner_disabled_message') ?? '',
    })
  })
  
  // --- IPQS cache ---
  router.get('/app/ipqs-cache', async (req: Request, res: Response) => {
    if (!requireAppAdminOrOwner(req, res)) return
    res.json(await getIpqsCacheStats())
  })

  router.put('/app/ipqs-cache/settings', cacheSettingsHandler('ipqs_cache', 'max_rows_per_type', IPQS_CACHE_DEFAULTS, getIpqsCacheStats))

  router.post('/app/ipqs-cache/purge', async (req: Request, res: Response) => {
    if (!requireAppAdminOrOwner(req, res)) return
    await purgeIpqsCache()
    res.json({ ok: true })
  })

  // --- Domain RDAP cache ---
  router.get('/app/domain-rdap-cache', async (req: Request, res: Response) => {
    if (!requireAppAdminOrOwner(req, res)) return
    res.json(await getDomainRdapCacheStats())
  })

  router.post('/app/domain-rdap-cache/purge', async (req: Request, res: Response) => {
    if (!requireAppAdminOrOwner(req, res)) return
    const deleted = await purgeDomainRdapCache()
    res.json({ ok: true, deleted })
  })

  router.post('/app/domain-rdap-cache/purge-misses', async (req: Request, res: Response) => {
    if (!requireAppAdminOrOwner(req, res)) return
    const deleted = await purgeDomainRdapCacheMisses()
    res.json({ ok: true, deleted })
  })

  // --- StopForumSpam cache ---
  router.get('/app/sfs-cache', async (req: Request, res: Response) => {
    if (!requireAppAdminOrOwner(req, res)) return
    res.json(await getSfsCacheStats())
  })

  router.put('/app/sfs-cache/settings', cacheSettingsHandler('sfs_cache', 'max_rows', SFS_CACHE_DEFAULTS, getSfsCacheStats))

  router.post('/app/sfs-cache/purge', async (req: Request, res: Response) => {
    if (!requireAppAdminOrOwner(req, res)) return
    const deleted = await purgeSfsCache()
    res.json({ ok: true, deleted })
  })

  // --- Instances list (read-only; detail/management routes live in the SaaS layer) ---
  router.get('/app/instances', (req: Request, res: Response) => {
    if (!requireAppAdminOrOwner(req, res)) return
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : undefined
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit as string ?? '50', 10) || 50))
    const offset = Math.max(0, parseInt(req.query.offset as string ?? '0', 10) || 0)
    const sortParam = req.query.sort
    const sort = sortParam === 'active_users' || sortParam === 'scanner' || sortParam === 'timeline_scan' ? sortParam : undefined
    const { instances, total } = listInstances({ search: search || undefined, limit, offset, sort })
    // One batch for the page, not a check per row: a page holds up to 500.
    const healths = timelineScanHealths(listSwitchedOnConfigs(instances.filter(i => i.timeline_scan_enabled).map(i => i.instance_id)))
    res.json({
      instances: instances.map(i => {
        const health = healths.get(i.instance_id)?.health
        return { ...i, timeline_scan_running: health !== undefined && isStreamRunning(health) }
      }),
      total,
    })
  })
  
  // ─── App-wide scanner stats ───────────────────────────────────────────────────
  
  // Instance ids are UUIDs now, so an optional instance_id query param is passed
  // through as-is (or undefined when absent/blank).
  function parseOptionalId(raw: unknown): string | undefined {
    return typeof raw === 'string' && raw ? raw : undefined
  }
  
  router.get('/app/scanner/stats', (req: Request, res: Response) => {
    if (!requireAppAdminOrOwner(req, res)) return
    res.json(getAppScannerStats(parseOptionalId(req.query.instance_id)))
  })
  
  router.get('/app/scanner/stats/history', (req: Request, res: Response) => {
    if (!requireAppAdminOrOwner(req, res)) return
    const groupBy = req.query.groupBy === 'year' ? 'year' : 'month'
    res.json(getAppScannerStatsHistory(parseOptionalId(req.query.instance_id), groupBy))
  })
  
  router.get('/app/scanner/stats/daily', (req: Request, res: Response) => {
    if (!requireAppAdminOrOwner(req, res)) return
    const now = new Date()
    const year = parseInt(req.query.year as string, 10) || now.getFullYear()
    const month = parseInt(req.query.month as string, 10) || (now.getMonth() + 1)
    res.json(getAppScannerStatsByDay(parseOptionalId(req.query.instance_id), year, month))
  })
  
  router.get('/app/scanner/stats/monthly', (req: Request, res: Response) => {
    if (!requireAppAdminOrOwner(req, res)) return
    const year = parseInt(req.query.year as string, 10) || new Date().getFullYear()
    res.json(getAppScannerStatsByMonth(parseOptionalId(req.query.instance_id), year))
  })

  router.get('/app/scanner/stats/action-counts', (req: Request, res: Response) => {
    if (!requireAppAdminOrOwner(req, res)) return
    try {
      const yearRaw = parseInt(req.query.year as string, 10)
      const monthRaw = parseInt(req.query.month as string, 10)
      // A window needs a valid year; month is optional but must be 1–12. A lone
      // or out-of-range month is dropped rather than forming an invalid date.
      const year = Number.isInteger(yearRaw) && yearRaw >= 2000 && yearRaw <= 3000 ? yearRaw : undefined
      const month = year != null && Number.isInteger(monthRaw) && monthRaw >= 1 && monthRaw <= 12 ? monthRaw : undefined
      const sort = req.query.sort === 'points' ? 'points' : 'count'
      res.json(getAppScannerReasonCounts(parseOptionalId(req.query.instance_id), { year, month, sort }))
    } catch (err) {
      console.error('[action-counts]', err)
      res.status(500).json({ error: 'Failed to compute reason counts' })
    }
  })

    return router
}
