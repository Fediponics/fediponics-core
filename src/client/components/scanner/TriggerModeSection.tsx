import { useState } from 'react'
import type { WebhookInfo } from './types.ts'
import { TokenStorageSection } from './TokenStorageSection.tsx'
import { EphemeralModeInfo } from './EphemeralModeInfo.tsx'

export function TriggerModeSection({
  instanceUrl,
  intervalEnabled, setIntervalEnabled,
  intervalMin, setIntervalMin,
  maxAccountAgeDays, setMaxAccountAgeDays,
  webhookInfo,
  webhookWorking,
  webhookSecretInput, setWebhookSecretInput,
  disableWebhook,
  saveWebhookSecret,
  ephemeralTokenMode,
  setEphemeralTokenMode,
  welcomePostEnabled,
}: {
  instanceUrl: string
  intervalEnabled: boolean; setIntervalEnabled: (v: boolean) => void
  intervalMin: number; setIntervalMin: (v: number) => void
  maxAccountAgeDays: number; setMaxAccountAgeDays: (v: number) => void
  webhookInfo: WebhookInfo | null
  webhookWorking: boolean
  webhookSecretInput: string; setWebhookSecretInput: (v: string) => void
  disableWebhook: () => void
  saveWebhookSecret: () => void
  // Token storage is reachable via the gear icon next to the section header.
  // Ephemeral mode disables the interval/webhook toggles below (storage gates
  // triggers); the gear panel stays interactive so users can toggle back.
  ephemeralTokenMode: boolean
  setEphemeralTokenMode: (v: boolean) => void
  welcomePostEnabled: boolean
}) {
  const [storageOpen, setStorageOpen] = useState(false)
  const currentModeLabel = ephemeralTokenMode ? 'Ephemeral — API only' : 'Stored token'

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-baseline gap-2 min-w-0">
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Trigger mode</p>
          <span className="text-xs text-gray-400 truncate">· Storage: {currentModeLabel}</span>
        </div>
        <button
          onClick={() => setStorageOpen(o => !o)}
          title={storageOpen ? 'Close token storage' : 'Edit token storage'}
          className="flex items-center gap-1 text-xs text-gray-400 hover:text-gray-600 transition-colors flex-shrink-0"
        >
          {storageOpen ? (
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          ) : (
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
          )}
        </button>
      </div>

      {storageOpen && (
        <div className="mb-3">
          <TokenStorageSection
            ephemeralTokenMode={ephemeralTokenMode}
            setEphemeralTokenMode={setEphemeralTokenMode}
          />
        </div>
      )}

      {/* When ephemeral is on, swap the interval/webhook toggles for the
          ephemeral info content — those triggers can't run without a stored
          token, so showing them disabled is just noise. */}
      {ephemeralTokenMode ? (
        <EphemeralModeInfo instanceUrl={instanceUrl} welcomePostEnabled={welcomePostEnabled} />
      ) : (
        <div className="border border-gray-100 rounded-lg divide-y divide-gray-100">
        {/* Interval polling */}
        <div className={`px-3 py-2.5 ${intervalEnabled ? 'bg-indigo-50' : ''}`}>
          <div className="flex items-start gap-2.5">
            <button
              onClick={() => setIntervalEnabled(!intervalEnabled)}
              className={`relative inline-flex h-5 w-8 items-center rounded-full transition-colors flex-shrink-0 mt-0.5 ${intervalEnabled ? 'bg-indigo-500' : 'bg-gray-200'}`}
            >
              <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${intervalEnabled ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
            </button>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-gray-800">Interval polling</p>
              <p className="text-xs text-gray-500">Checks the 80 newest accounts on a timer. Works everywhere.</p>
              {intervalEnabled && (
                <div className="flex items-center gap-3 flex-wrap mt-2">
                  <div className="flex items-center gap-2">
                    <label className="text-xs text-gray-500 whitespace-nowrap">Every</label>
                    <select
                      value={intervalMin}
                      onChange={(e) => setIntervalMin(Number(e.target.value))}
                      className="px-2 py-1 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      {[5, 10, 15, 20].map(m => <option key={m} value={m}>{m} min</option>)}
                    </select>
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="text-xs text-gray-500 whitespace-nowrap">Max age</label>
                    <select
                      value={maxAccountAgeDays}
                      onChange={(e) => setMaxAccountAgeDays(Number(e.target.value))}
                      className="px-2 py-1 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      {[1, 3, 5, 7].map(d => <option key={d} value={d}>{d} {d === 1 ? 'day' : 'days'}</option>)}
                    </select>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
        {/* Webhook */}
        <div className={`px-3 py-2.5 space-y-3 ${webhookInfo?.webhook_active ? 'bg-indigo-50' : ''}`}>
          <div className="flex items-center gap-2.5">
            <button
              onClick={() => { if (webhookInfo?.webhook_active) void disableWebhook() }}
              disabled={!webhookInfo?.webhook_active && !webhookInfo?.webhook_url}
              className={`relative inline-flex h-5 w-8 items-center rounded-full transition-colors flex-shrink-0 disabled:opacity-40 ${webhookInfo?.webhook_active ? 'bg-indigo-500' : 'bg-gray-200'}`}
            >
              <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${webhookInfo?.webhook_active ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
            </button>
            <div>
              <p className="text-sm font-medium text-gray-800">Webhook (account.created)</p>
              <p className="text-xs text-gray-500">
                Mastodon pushes each new account immediately. Set up in your Mastodon admin panel under{' '}
                <strong>Administration &gt; Webhooks</strong>, then paste the secret it shows you below.
              </p>
            </div>
          </div>

          {webhookInfo?.webhook_url ? (
            webhookInfo.webhook_active ? null : (
              <div className="space-y-1.5 pl-5">
                <p className="text-xs font-medium text-gray-600">1. Add this URL in Mastodon's webhook settings:</p>
                <div className="flex items-center gap-2">
                  <code className="flex-1 text-xs font-mono bg-white border border-gray-200 px-2 py-1.5 rounded-lg text-gray-700 break-all">{webhookInfo.webhook_url}</code>
                  <button
                    onClick={() => void navigator.clipboard.writeText(webhookInfo.webhook_url!)}
                    className="px-2 py-1.5 text-xs border border-gray-200 rounded-lg text-gray-500 hover:bg-white whitespace-nowrap"
                  >Copy</button>
                </div>
                <p className="text-xs text-gray-500">Select the <strong>account.created</strong> event.</p>

                <p className="text-xs font-medium text-gray-600 pt-1">2. Paste the secret Mastodon generated:</p>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={webhookSecretInput}
                    onChange={(e) => setWebhookSecretInput(e.target.value)}
                    placeholder="Paste secret here…"
                    className="flex-1 px-3 py-1.5 border border-gray-200 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <button
                    onClick={() => void saveWebhookSecret()}
                    disabled={webhookWorking || webhookSecretInput.trim().length === 0}
                    className="px-3 py-1.5 bg-indigo-600 text-white text-sm rounded-lg hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap"
                  >{webhookWorking ? 'Saving…' : 'Save secret'}</button>
                </div>
              </div>
            )
          ) : (
            <p className="text-xs text-amber-600 pl-5">
              Set <code className="font-mono bg-amber-50 px-1 rounded">APP_URL=https://your-server.example.com</code> to get your webhook URL.
            </p>
          )}
        </div>
        </div>
      )}
    </div>
  )
}
