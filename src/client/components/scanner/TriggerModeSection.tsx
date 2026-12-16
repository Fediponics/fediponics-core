import { Link } from 'react-router-dom'
import { TokenStorageNote } from '../TokenStorageNote.tsx'
import { EphemeralModeInfo } from './EphemeralModeInfo.tsx'
import { BOT_SCANNER_API_DOCS_PATH } from '../BotScannerApiDocs.tsx'
import { PlanLockedNote } from './PlanLockedNote.tsx'
import { IntervalSelect } from './IntervalSelect.tsx'
import { OptionDropdown } from './OptionDropdown.tsx'

export function TriggerModeSection({
  intervalEnabled, setIntervalEnabled,
  intervalMin, setIntervalMin,
  intervalOptions = [5, 10, 15, 20, 30, 60, 90, 120],
  intervalFloorMinutes = 1,
  maxAccountAgeDays, setMaxAccountAgeDays,
  webhookActive,
  webhookScanningLocked = false,
  ephemeralTokenMode,
}: {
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
  // — swaps the webhook status row's copy for an upgrade note.
  webhookScanningLocked?: boolean
  // The instance's token storage, set under Settings. Ephemeral mode swaps
  // the interval/webhook toggles below for the API instructions.
  ephemeralTokenMode: boolean
}) {
  return (
    <div>
      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Trigger mode</p>
      <div className="mb-3">
        <TokenStorageNote
          ephemeral={ephemeralTokenMode}
          effect={ephemeralTokenMode
            ? 'Scheduled and webhook scans are off: no token is kept to run them. Run scans from this page, or through the bot scanner API below with your own token.'
            : <>
                The scanner&apos;s account keeps its token after signing out, so scheduled and webhook scans keep running.
                You can also trigger scans from your own scripts through the{' '}
                <Link to={BOT_SCANNER_API_DOCS_PATH} className="text-indigo-600 hover:underline">API</Link>.
              </>}
        />
      </div>

      {/* When ephemeral is on, swap the interval/webhook toggles for the
          ephemeral info content — those triggers can't run without a stored
          token, so showing them disabled is just noise. */}
      {ephemeralTokenMode ? (
        <EphemeralModeInfo />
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
