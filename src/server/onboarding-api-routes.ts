// ─── Audience: external, stateless callers (cron, CI, bots), like
// bot-scanner-routes.ts. In Ephemeral mode nothing sends welcome posts
// unattended, so this is how they go out: each call finds new sign-ups and
// sends what's due, from the caller's account. The token is never stored.
// Ephemeral instances only: Stored ones send unattended from the chosen account.
import * as Sentry from '@sentry/node'
import { Router, Request, Response } from 'express'
import { authenticateApiCaller, instanceRateLimit } from './bot-scanner-routes.js'
import { sendOnboardingAsCaller, onboardingMaxDelay, WELCOME_POSTS_OFF } from './onboarding-scanner.js'
import { getScannerEntitlements } from './entitlements-hooks.js'
import { isEphemeralInstance, type Token } from './db/index.js'

const SENDS_AUTOMATICALLY = 'This instance stores a token, so welcome posts already send automatically from the account chosen in Settings. This call is for Ephemeral mode.'

const rateLimit = instanceRateLimit()
export const __testing = rateLimit

const router = Router()

// POST /onboarding/send — Authorization: Bearer <token>, X-Mastodon-Instance: <https URL>
// Mounted at /onboarding/send (create-app.ts).
router.post('/', async (req: Request, res: Response) => {
  const caller = await authenticateApiCaller(req, res)
  if (!caller) return
  const { accessToken, instance, verify } = caller

  // After verification, so an anonymous caller can't probe for lapsed plans.
  const entitlements = getScannerEntitlements(instance.id)
  if (!entitlements.externalScanApiEnabled || !entitlements.onboardingEnabled) {
    res.status(402).json({ error: 'Subscription required' })
    return
  }

  // Before the rate limit, so a call while welcome posts are off doesn't use up the minute.
  if (onboardingMaxDelay(instance.id) === null) { res.status(409).json({ error: WELCOME_POSTS_OFF }); return }
  // Stored mode already sends from the chosen account; a second sender would split who welcomes members.
  if (!isEphemeralInstance(instance.id)) { res.status(409).json({ error: SENDS_AUTOMATICALLY }); return }

  const retryAfter = rateLimit.check(instance.id)
  if (retryAfter !== null) {
    res.set('Retry-After', String(retryAfter))
    res.status(429).json({ error: 'Rate limited. Try again later.', retry_after_seconds: retryAfter })
    return
  }
  rateLimit.note(instance.id)

  // Mastodon doesn't say which scopes a token holds. Sending tries anyway: a
  // refused post or image upload comes back as a warning, and image posts are held back.
  const token: Token = {
    id: 'api-caller', instance_id: instance.id, access_token: accessToken, token_type: 'Bearer',
    scope: '', username: verify.username || null,
    display_name: null, color: null, app_user_id: null, is_instance_admin: null,
  }
  try {
    const result = await sendOnboardingAsCaller(instance.id, token)
    if (!result.ok) { res.status(result.status).json({ error: result.error }); return }
    res.json({ ok: true, instance_url: instance.instance_url, username: verify.username, sent: result.sent, warnings: result.warnings })
  } catch (err) {
    // Don't echo the message, and keep the bearer token out of logs and Sentry.
    const scrub = (text: string) => text.split(accessToken).join('[Filtered]')
    const safeErr = new Error(scrub(err instanceof Error ? err.message : String(err)))
    if (err instanceof Error && err.stack) safeErr.stack = scrub(err.stack)
    console.error(`[onboarding-api] send threw unexpectedly: ${safeErr.message}`)
    Sentry.withScope((scope) => {
      scope.setTag('instanceId', instance.id)
      scope.setTag('source', 'onboarding-api')
      Sentry.captureException(safeErr)
    })
    res.status(500).json({ error: 'Internal error while sending welcome posts' })
  }
})

export default router
