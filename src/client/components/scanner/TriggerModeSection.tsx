import { useState } from 'react'
import { Link } from 'react-router-dom'
import { TokenStorageSection } from './TokenStorageSection.tsx'
import { EphemeralModeInfo } from './EphemeralModeInfo.tsx'
import { PlanLockedNote } from './PlanLockedNote.tsx'
import { IntervalSelect } from './IntervalSelect.tsx'
import { OptionDropdown } from './OptionDropdown.tsx'

export function TriggerModeSection({
  instanceUrl,
  intervalEnabled, setIntervalEnabled,
  intervalMin, setIntervalMin,
  intervalOptions = [5, 10, 15, 20, 30, 60, 90, 120],
  intervalFloorMinutes = 1,
  maxAccountAgeDays, setMaxAccountAgeDays,
  webhookActive,
  webhookScanningLocked = false,
  ephemeralTokenMode,
  setEphemeralTokenMode,
  automaticScanningEnabled,
}: {
  instanceUrl: string
  intervalEnabled: boolean; setIntervalEnabled: (v: boolean) => void
  intervalMin: number; setIntervalMin: (v: number) => void
  // Every choice to offer, including ones a lower tier doesn't get (IntervalSelect locks those, not this list).
  intervalOptions?: number[]
  intervalFloorMinutes?: number // Default 1 = no floor (self-hosted).
  maxAccountAgeDays: number; setMaxAccountAgeDays: (v: number) => void
  // The webhook itself is a shared, instance-wide credential set up under
  // Settings (see settings/WebhookSection.tsx); this tab only shows whether
  // it's connected, not the URL/secret editing UI.
  webhookActive: boolean
  // True when the caller's plan doesn't include webhook-triggered scanning
  // (Basic tier) — swaps the webhook status row's copy for an upgrade note.
  webhookScanningLocked?: boolean
  // Token storage is reachable via the gear icon next to the section header.
  // Ephemeral mode disables the interval/webhook toggles below (storage gates
  // triggers); the gear panel stays interactive so users can toggle back.
  ephemeralTokenMode: boolean
  setEphemeralTokenMode: (v: boolean) => void
  // "Automatic scanning" master toggle (BotScannerTab's config.enabled) —
  // only read once, to decide storageOpen's initial value below.
  automaticScanningEnabled: boolean
}) {
  // Opens by default when the scanner is off and storage is still the
  // default (Store OAuth token), so this doesn't stay hidden behind the
  // gear icon. Initial value only — later changes don't reopen/reclose it.
  const [storageOpen, setStorageOpen] = useState(() => !automaticScanningEnabled && !ephemeralTokenMode)
  const currentModeLabel = ephemeralTokenMode ? 'Ephemeral (API only)' : 'Stored token'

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
          className="flex items-center gap-1 text-xs text-gray-400 hover:text-gray-600 transition-colors shrink-0"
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
        <EphemeralModeInfo instanceUrl={instanceUrl} />
      ) : (
        <div className="border border-gray-100 rounded-lg divide-y divide-gray-100">
        {/* Interval polling */}
        <div className={`px-3 py-2.5 ${intervalEnabled ? 'bg-indigo-50' : ''}`}>
          <div className="flex items-start gap-2.5">
            <button
              onClick={() => setIntervalEnabled(!intervalEnabled)}
              className={`relative inline-flex h-5 w-8 items-center rounded-full transition-colors shrink-0 mt-0.5 ${intervalEnabled ? 'bg-indigo-500' : 'bg-gray-200'}`}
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
                    <IntervalSelect
                      value={intervalMin}
                      onChange={setIntervalMin}
                      options={intervalOptions}
                      floorMinutes={intervalFloorMinutes}
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="text-xs text-gray-500 whitespace-nowrap">Max age</label>
                    <OptionDropdown
                      value={maxAccountAgeDays}
                      onChange={setMaxAccountAgeDays}
                      options={[1, 3, 5, 7]}
                      formatLabel={(d) => `${d} ${d === 1 ? 'day' : 'days'}`}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
        {/* Webhook: status only; set up under Settings, shared with Onboarding. */}
        <div className="px-3 py-2.5">
          <div className="flex items-center gap-2.5">
            <span className={`inline-flex h-2.5 w-2.5 rounded-full shrink-0 ${webhookActive ? 'bg-green-500' : 'bg-gray-300'}`} />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-gray-800">Webhook (account.created)</p>
              {webhookScanningLocked ? (
                <PlanLockedNote>Instant webhook-triggered scanning isn&apos;t available on your plan. Upgrade your plan to unlock it.</PlanLockedNote>
              ) : (
                <p className="text-xs text-gray-500">
                  {webhookActive ? 'Connected: Mastodon pushes new accounts immediately.' : 'Not configured.'}{' '}
                  Manage under <Link to="/settings" className="text-indigo-600 hover:underline">Settings</Link>.
                </p>
              )}
            </div>
          </div>
        </div>
        </div>
      )}
    </div>
  )
}
