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
import { CORE_SIGNUP_MODES } from '../../shared/signup-modes.js'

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

  router.put('/app/ipqs-cache/settings', async (req: Request, res: Response) => {
    if (!requireAppAdminOrOwner(req, res)) return
    const { ttl_days, max_rows_per_type } = req.body as { ttl_days?: unknown; max_rows_per_type?: unknown }
    if (ttl_days !== undefined) {
      const v = Number(ttl_days)
      if (!Number.isInteger(v) || v < 1 || v > REPUTATION_CACHE_MAX_TTL_DAYS) { res.status(400).json({ error: `ttl_days must be 1–${REPUTATION_CACHE_MAX_TTL_DAYS}` }); return }
      setAppSetting('ipqs_cache_ttl_days', String(v))
    }
    if (max_rows_per_type !== undefined) {
      const v = Number(max_rows_per_type)
      if (!Number.isInteger(v) || v < 100 || v > 50000) { res.status(400).json({ error: 'max_rows_per_type must be 100–50000' }); return }
      setAppSetting('ipqs_cache_max_rows_per_type', String(v))
    }
    res.json({ ok: true, defaults: IPQS_CACHE_DEFAULTS, ...await getIpqsCacheStats() })
  })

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

  router.put('/app/sfs-cache/settings', async (req: Request, res: Response) => {
    if (!requireAppAdminOrOwner(req, res)) return
    const { ttl_days, max_rows } = req.body as { ttl_days?: unknown; max_rows?: unknown }
    if (ttl_days !== undefined) {
      const v = Number(ttl_days)
      if (!Number.isInteger(v) || v < 1 || v > REPUTATION_CACHE_MAX_TTL_DAYS) { res.status(400).json({ error: `ttl_days must be 1–${REPUTATION_CACHE_MAX_TTL_DAYS}` }); return }
      setAppSetting('sfs_cache_ttl_days', String(v))
    }
    if (max_rows !== undefined) {
      const v = Number(max_rows)
      if (!Number.isInteger(v) || v < 100 || v > 50000) { res.status(400).json({ error: 'max_rows must be 100–50000' }); return }
      setAppSetting('sfs_cache_max_rows', String(v))
    }
    res.json({ ok: true, defaults: SFS_CACHE_DEFAULTS, ...await getSfsCacheStats() })
  })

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
    const sort = sortParam === 'active_users' || sortParam === 'scanner' ? sortParam : undefined
    res.json(listInstances({ search: search || undefined, limit, offset, sort }))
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
