// Configuration for the single Mastodon admin webhook (account.created)
// this app receives at POST /webhooks/:instanceId. The secret is
// instance-wide since the bot scanner and onboarding both react to the
// same delivery independently, so it lives in instance_settings rather
// than either feature's config.
import { Router, Request, Response } from 'express'
import { getInstanceSetting, setInstanceSetting, listWebhookDeliveries } from './db/index.js'

const router = Router()

function getWebhookUrl(instanceId: string): string | null {
  const base = process.env.APP_URL?.replace(/\/$/, '')
  return base ? `${base}/webhooks/${instanceId}` : null
}

// GET /api/webhook/status
router.get('/status', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const instanceUrl = req.session!.instance.instance_url
  res.json({
    webhook_active: getInstanceSetting(instanceUrl, 'webhook_secret') !== null,
    webhook_url: getWebhookUrl(instanceId),
    webhook_base_url_configured: Boolean(process.env.APP_URL),
    // Lets a caller build the /webhooks/:instanceId URL itself against
    // whatever origin it's actually running behind, for setups (including
    // this app's own e2e tests) where APP_URL isn't configured.
    instance_id: instanceId,
  })
})

// GET /api/webhook/deliveries: recent delivery attempts, for debugging a
// webhook that's configured but doesn't seem to be firing in production —
// see create-app.ts's /webhooks/:instanceId handler for what gets recorded.
router.get('/deliveries', async (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  res.json({ deliveries: await listWebhookDeliveries(instanceId) })
})

// POST /api/webhook/secret: save the secret shown by Mastodon's admin UI.
// Mastodon admin/moderator only (per-instance).
router.post('/secret', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const instanceUrl = req.session!.instance.instance_url
  const { secret } = req.body as { secret?: string }
  if (!secret || typeof secret !== 'string' || secret.trim().length === 0) {
    res.status(400).json({ error: 'Secret is required' }); return
  }
  setInstanceSetting(instanceUrl, 'webhook_secret', secret.trim())
  res.json({ ok: true, webhook_url: getWebhookUrl(instanceId) })
})

// POST /api/webhook/disable: clear the webhook secret.
// Mastodon admin/moderator only (per-instance).
router.post('/disable', (req: Request, res: Response) => {
  const instanceUrl = req.session!.instance.instance_url
  setInstanceSetting(instanceUrl, 'webhook_secret', null)
  res.json({ ok: true })
})

export default router
