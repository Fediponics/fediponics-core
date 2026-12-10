import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../../lib/api.ts'
import { timeAgo } from '../../lib/timeAgo.ts'
import type { WebhookDelivery, WebhookInfo } from '../scanner/types.ts'
import { PlanLockedNote } from '../scanner/PlanLockedNote.tsx'

const OUTCOME_LABEL: Record<WebhookDelivery['outcome'], string> = {
  processed: 'Received',
  ignored_event: 'Received (ignored event)',
  bad_signature: 'Rejected: signature mismatch',
  missing_signature: 'Rejected: no signature sent',
  no_secret_configured: 'Rejected: no secret configured',
  invalid_json: 'Rejected: invalid JSON body',
}

const OUTCOME_CLASS: Record<WebhookDelivery['outcome'], string> = {
  processed: 'bg-green-50 text-green-700 border-green-200',
  ignored_event: 'bg-gray-50 text-gray-600 border-gray-200',
  bad_signature: 'bg-red-50 text-red-700 border-red-200',
  missing_signature: 'bg-red-50 text-red-700 border-red-200',
  no_secret_configured: 'bg-red-50 text-red-700 border-red-200',
  invalid_json: 'bg-amber-50 text-amber-700 border-amber-200',
}

// Recent-deliveries debug panel: the "Connected" badge above only
// reflects whether a secret is stored, not whether Mastodon actually
// called this endpoint. A mismatch gets a 404 Mastodon treats as
// "delivered, don't retry," so a misconfigured secret fails silently —
// this panel is the only place that's visible.
function DeliveriesPanel({ deliveries, webhookUrl }: { deliveries: WebhookDelivery[]; webhookUrl: string | null }) {
  if (deliveries.length === 0) {
    return (
      <p className="text-xs text-gray-500 mt-3 pt-3 border-t border-gray-100">
        No webhook deliveries recorded yet. If you just set this up, create a test account
        on your Mastodon instance and check back. If deliveries still don't show up here,
        Mastodon likely isn't reaching this server at all (check its own webhook settings
        and that this URL is publicly reachable); a wrong secret would still show up below
        as a rejected delivery.
      </p>
    )
  }
  // Newest first. A rejected request to the new URL (e.g. an unsigned test) says nothing about where Mastodon sends.
  const latestAccepted = deliveries.find((d) => d.outcome === 'processed' || d.outcome === 'ignored_event')
  return (
    <div className="mt-3 pt-3 border-t border-gray-100">
      {/* Accepted deliveries only: rejects to a legacy id are never recorded (create-app.ts). */}
      {latestAccepted?.via_legacy_id && webhookUrl && (
        <div className="mb-3 p-3 rounded-lg border border-amber-200 bg-amber-50 text-xs text-amber-800 space-y-1.5">
          <p>
            Mastodon is sending to an older webhook URL. It still works for now, but please change the URL
            under <strong>Administration &gt; Webhooks</strong> in Mastodon to this one. The secret stays the same.
          </p>
          <code className="block font-mono bg-white border border-amber-200 px-2 py-1.5 rounded break-all">{webhookUrl}</code>
        </div>
      )}
      <p className="text-xs font-medium text-gray-600 mb-2">Recent deliveries</p>
      <ul className="space-y-1.5">
        {deliveries.map((d) => (
          <li key={d.id} className="flex items-center gap-2 text-xs">
            <span className="text-gray-400 w-16 shrink-0">{timeAgo(d.received_at)}</span>
            <span className={`px-1.5 py-0.5 rounded border ${OUTCOME_CLASS[d.outcome]}`}>
              {OUTCOME_LABEL[d.outcome]}
            </span>
            {d.event && <span className="text-gray-500">{d.event}</span>}
            {d.username && <span className="text-gray-500">@{d.username}</span>}
          </li>
        ))}
      </ul>
    </div>
  )
}

// Shared, instance-wide webhook config: one Mastodon-side subscription
// (account.created) feeds both the bot scanner and the onboarding signup
// queue, each independently toggleable on its own tab. This is the one
// place the URL/secret are set up; TriggerModeSection and OnboardingTab
// each show just a small status + link back here.
export default function WebhookSection({ webhookScanningEnabled = true }: { webhookScanningEnabled?: boolean }) {
  const [info, setInfo] = useState<WebhookInfo | null>(null)
  const [deliveries, setDeliveries] = useState<WebhookDelivery[]>([])
  const [working, setWorking] = useState(false)
  const [secretInput, setSecretInput] = useState('')

  const fetchInfo = useCallback(async () => {
    const [res, deliveriesRes] = await Promise.all([
      apiFetch('/api/webhook/status'),
      apiFetch('/api/webhook/deliveries'),
    ])
    if (res.ok) setInfo(await res.json() as WebhookInfo)
    if (deliveriesRes.ok) setDeliveries((await deliveriesRes.json() as { deliveries: WebhookDelivery[] }).deliveries)
  }, [])

  useEffect(() => { fetchInfo() }, [fetchInfo])

  const saveSecret = async () => {
    setWorking(true)
    const res = await apiFetch('/api/webhook/secret', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: secretInput.trim() }),
    })
    if (res.ok) { setSecretInput(''); await fetchInfo() }
    else { const d = await res.json() as { error?: string }; alert(d.error ?? 'Failed to save secret') }
    setWorking(false)
  }

  const disable = async () => {
    setWorking(true)
    const res = await apiFetch('/api/webhook/disable', { method: 'POST' })
    if (res.ok) await fetchInfo()
    setWorking(false)
  }

  return (
    <div className="bg-white rounded-xl border border-gray-200">
      <div className="p-6">
        <h3 className="font-medium text-gray-900 mb-1">Webhook (account.created)</h3>
        <p className="text-sm text-gray-500 mb-4">
          Mastodon pushes each new account to this app immediately, instead of it having to poll.
          Used by both the Bot Scanner and Onboarding; each still has its own on/off switch on its
          own tab; this just sets up the one shared subscription both of them listen for.
        </p>

        {!webhookScanningEnabled && (
          <PlanLockedNote>On your current plan, this webhook can&apos;t trigger the Bot Scanner. Upgrade your plan to unlock it.</PlanLockedNote>
        )}

        <div className="flex items-center gap-2.5 mb-3">
          <span className={`inline-flex h-2.5 w-2.5 rounded-full shrink-0 ${info?.webhook_active ? 'bg-green-500' : 'bg-gray-300'}`} />
          <span className="text-sm font-medium text-gray-800">{info?.webhook_active ? 'Connected' : 'Not configured'}</span>
        </div>

        {info?.webhook_active ? (
          <button
            onClick={() => void disable()}
            disabled={working}
            className="px-4 py-2 text-sm font-medium text-red-600 border border-red-200 rounded-lg hover:bg-red-50 disabled:opacity-50 transition-colors"
          >
            {working ? 'Disabling…' : 'Disable webhook'}
          </button>
        ) : info?.webhook_url ? (
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-gray-600">1. Add this URL in Mastodon's webhook settings:</p>
            <div className="flex items-center gap-2">
              <code className="flex-1 text-xs font-mono bg-gray-50 border border-gray-200 px-2 py-1.5 rounded-lg text-gray-700 break-all">{info.webhook_url}</code>
              <button
                onClick={() => void navigator.clipboard.writeText(info.webhook_url!)}
                className="px-2 py-1.5 text-xs border border-gray-200 rounded-lg text-gray-500 hover:bg-gray-50 whitespace-nowrap"
              >Copy</button>
            </div>
            <p className="text-xs text-gray-500">
              Set up in your Mastodon admin panel under <strong>Administration &gt; Webhooks</strong>,
              selecting the <strong>account.created</strong> event. If sign-ups need approval, also select{' '}
              <strong>account.approved</strong> so the Bot Scanner rechecks each account as soon as it's approved.
            </p>

            <p className="text-xs font-medium text-gray-600 pt-1">2. Paste the secret Mastodon generated:</p>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={secretInput}
                onChange={(e) => setSecretInput(e.target.value)}
                placeholder="Paste secret here…"
                className="flex-1 px-3 py-1.5 border border-gray-200 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <button
                onClick={() => void saveSecret()}
                disabled={working || secretInput.trim().length === 0}
                className="px-3 py-1.5 bg-indigo-600 text-white text-sm rounded-lg hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap"
              >{working ? 'Saving…' : 'Save secret'}</button>
            </div>
          </div>
        ) : (
          <p className="text-xs text-amber-600">
            Set <code className="font-mono bg-amber-50 px-1 rounded">APP_URL=https://your-server.example.com</code> to get your webhook URL.
          </p>
        )}

        {/* Shown whenever a webhook is either live or mid-setup (URL issued,
            secret not yet saved): deliveries can arrive, and be recorded, in
            both states, including right after "Disable webhook" is clicked. */}
        {(info?.webhook_active || info?.webhook_url) && <DeliveriesPanel deliveries={deliveries} webhookUrl={info?.webhook_url ?? null} />}
      </div>
    </div>
  )
}
