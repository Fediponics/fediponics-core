// The instance's token storage: Stored (the default) or Ephemeral, where
// every sign-out deletes the token, nothing runs unattended, and admins
// trigger tools through the API (/bot-scanner/run, /onboarding/send). It
// affects every tool, so it's set here, by instance administrators only;
// each tool's page shows what it means for that tool.
import { Router, Request, Response } from 'express'
import {
  isEphemeralInstance, updateScannerConfig, clearOrphanTokensForInstance, countOrphanTokensForInstance,
  setOnboardingLastSendWarning, setOnboardingBudgetWarning,
} from './db/index.js'
import { dismissTimelineScanStorageNotice } from './db/timeline-scan.js'
import { syncTimelineScanNow } from './timeline-scan/supervisor.js'
import { stored } from './scanner-config-patch.js'
import { SCANNER_CONFIG_DEFAULTS as D } from './db/scanner-config-defaults.js'
import { disableScanner, broadcastState } from './scanner.js'
import type { ActiveSession } from './db/sessions.js'

const router = Router()

const status = (s: ActiveSession) => {
  const ephemeral = isEphemeralInstance(s.instance.id)
  return {
    ephemeral,
    can_change: s.token.is_instance_admin === 1,
    // Tokens left by sign-ins that ended without signing out: leaks only in Ephemeral mode.
    orphan_token_count: ephemeral ? countOrphanTokensForInstance(s.instance.id) : 0,
  }
}

// GET /api/token-storage
router.get('/', (req: Request, res: Response) => {
  res.json(status(req.session!))
})

// PUT /api/token-storage { ephemeral: boolean }
router.put('/', async (req: Request, res: Response) => {
  const s = req.session!
  const ephemeral = (req.body as { ephemeral?: unknown } | undefined)?.ephemeral
  if (typeof ephemeral !== 'boolean') { res.status(400).json({ error: 'ephemeral must be a boolean' }); return }
  if (s.token.is_instance_admin !== 1) {
    res.status(403).json({ error: 'Only an administrator of this instance can change token storage.' }); return
  }
  const instanceId = s.instance.id
  const was = isEphemeralInstance(instanceId)
  if (ephemeral === was) { res.json(status(s)); return }

  if (ephemeral) {
    // No token outlives its sign-in, so nothing can run unattended: the
    // scanner's scheduled and webhook scans go off (only the API runs it).
    updateScannerConfig(instanceId, {
      ephemeral_token_mode: true, enabled: stored(false, D.enabled), interval_enabled: stored(false, D.interval_enabled),
    })
    disableScanner(instanceId)
    // Every token nobody is signed in with would show as a leak at once, so
    // they're signed out now, except the caller's. Tools' tokens go too
    // (nothing runs unattended), but their choices stay for the next sign-in.
    clearOrphanTokensForInstance(instanceId, s.token.id)
    // Unattended welcome posts stop, so their saved warnings would never clear.
    await setOnboardingLastSendWarning(instanceId, null)
    await setOnboardingBudgetWarning(instanceId, null)
    // Migration 045's notice says the instance stores tokens, no longer true.
    dismissTimelineScanStorageNotice(instanceId)
  } else {
    updateScannerConfig(instanceId, { ephemeral_token_mode: false })
  }
  broadcastState(instanceId)
  // Timeline scan's stream may now need to stop, or may start.
  syncTimelineScanNow()
  res.json(status(s))
})

export default router
