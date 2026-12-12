// Scanner token preference + IPQS/AbuseIPDB API key management, split out of
// scanner-routes.ts. Mounted by that router at the same base path
// (/api/scanner) — per-instance Mastodon admin/moderator routes, see the
// audience note at the top of scanner-routes.ts. Only the secret keys
// themselves live here; vendor selection and the per-vendor enabled flag are
// staged through the main POST /config Save settings flow.
import crypto from 'crypto'
import { Router, Request, Response } from 'express'
import { getInstanceSetting, setInstanceSetting, getTokensForInstance, setScannerPreferredToken, getScannerPreferredTokenId, getScannerToken, isUsableToken, releaseReplacedToken, releasedOnSwitch, tokenUsername, chosenState } from './db/index.js'
import { broadcastState, disableScanner } from './scanner.js'
import { reportSettingChanges } from './setting-change-hooks.js'
import { getRemoteSignalsStatus } from './signals-remote-hook.js'

const router = Router()

// GET /api/scanner/shared-signals — whether a Fediponics shared signals key
// is set (FEDIPONICS_API_KEY) and how the API last answered each call.
// The key itself is never returned.
router.get('/shared-signals', (_req: Request, res: Response) => {
  res.json(getRemoteSignalsStatus())
})

function tokenInfo(instanceId: string) {
  const current = getScannerToken(instanceId)
  const preferred = getScannerPreferredTokenId(instanceId)
  return {
    current_token_id: current?.id ?? null, preferred_token_id: preferred, chosen_username: tokenUsername(instanceId, preferred),
    chosen_state: chosenState(preferred, current !== null),
    username: current?.username ?? null, available: getTokensForInstance(instanceId),
    releases_on_switch: releasedOnSwitch(instanceId, current?.id ?? null, 'bot_scanner_config'),
  }
}

// GET /api/scanner/token — the scanner's chosen account and the ones it could use
router.get('/token', (req: Request, res: Response) => {
  res.json(tokenInfo(req.session!.instance.id))
})

// POST /api/scanner/token — choose the scanner's account, or none (which
// switches the scanner off). The token it stops using is signed out if
// nothing else keeps it and nobody is signed in with it.
router.post('/token', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const { token_id } = req.body as { token_id: string | null }
  if (token_id !== null && (typeof token_id !== 'string' || !isUsableToken(instanceId, token_id))) {
    res.status(400).json({ error: 'token_id must be one of this instance\'s signed-in accounts, or null' })
    return
  }
  if (token_id === null) disableScanner(instanceId)
  const previous = setScannerPreferredToken(instanceId, token_id)
  releaseReplacedToken(instanceId, previous, token_id)
  // What counts as kept changed: update every open Sign out tooltip.
  broadcastState(instanceId)
  res.json(tokenInfo(instanceId))
})

// Tells one key from another in the settings change record without storing either.
function keyFingerprint(key: string | null): string | null {
  return key ? `set:${crypto.createHash('sha256').update(key).digest('hex').slice(0, 8)}` : null
}

function maskKey(key: string | null): string | null {
  return key ? `${'•'.repeat(Math.max(0, key.length - 4))}${key.slice(-4)}` : null
}

function getIpqsState(instanceUrl: string) {
  const key = getInstanceSetting(instanceUrl, 'ipqs_api_key')
  return { has_key: key !== null, masked_key: maskKey(key) }
}

// GET /api/scanner/ipqs-key
router.get('/ipqs-key', (req: Request, res: Response) => {
  res.json(getIpqsState(req.session!.instance.instance_url))
})

// POST /api/scanner/ipqs-key — Mastodon admin/moderator only (per-instance).
// Only manages the API key itself. The vendor toggle and the per-vendor
// enabled flag are staged through the main /config Save settings flow.
router.post('/ipqs-key', (req: Request, res: Response) => {
  const instanceUrl = req.session!.instance.instance_url
  const { api_key } = req.body as { api_key?: string | null }
  if (api_key !== undefined) {
    const value = typeof api_key === 'string' && api_key.trim().length > 0 ? api_key.trim() : null
    const previous = getInstanceSetting(instanceUrl, 'ipqs_api_key')
    setInstanceSetting(instanceUrl, 'ipqs_api_key', value)
    reportSettingChanges(req.session!, [{ setting: 'ipqs.api_key', from: keyFingerprint(previous), to: keyFingerprint(value) }])
  }
  res.json({ ok: true, ...getIpqsState(instanceUrl) })
})

function getAbuseIpdbState(instanceUrl: string) {
  const key = getInstanceSetting(instanceUrl, 'abuseipdb_api_key')
  return { has_key: key !== null, masked_key: maskKey(key) }
}

// GET /api/scanner/abuseipdb-key
router.get('/abuseipdb-key', (req: Request, res: Response) => {
  res.json(getAbuseIpdbState(req.session!.instance.instance_url))
})

// POST /api/scanner/abuseipdb-key — Mastodon admin/moderator only (per-instance).
// Only manages the API key itself; see /ipqs-key note above.
router.post('/abuseipdb-key', (req: Request, res: Response) => {
  const instanceUrl = req.session!.instance.instance_url
  const { api_key } = req.body as { api_key?: string | null }
  if (api_key !== undefined) {
    const value = typeof api_key === 'string' && api_key.trim().length > 0 ? api_key.trim() : null
    // AbuseIPDB keys are 80-char lowercase hex; reject obvious paste errors but
    // tolerate format drift by only enforcing a sane length range.
    if (value !== null && (value.length < 40 || value.length > 200)) {
      res.status(400).json({ error: 'AbuseIPDB API key looks malformed (expected ~80 characters)' }); return
    }
    const previous = getInstanceSetting(instanceUrl, 'abuseipdb_api_key')
    setInstanceSetting(instanceUrl, 'abuseipdb_api_key', value)
    reportSettingChanges(req.session!, [{ setting: 'abuseipdb.api_key', from: keyFingerprint(previous), to: keyFingerprint(value) }])
  }
  res.json({ ok: true, ...getAbuseIpdbState(instanceUrl) })
})

// Webhook URL/secret configuration moved to webhook-routes.ts (mounted at
// /api/webhook): it's a shared, instance-wide credential now, not scanner-owned.

export default router
