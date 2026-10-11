import type { ReactNode } from 'react'
import type { ScannerConfig } from './types.ts'
import { formatTimeRemaining } from '../../lib/formatTimeRemaining.ts'

interface Props {
  scopeErrorBanner: ReactNode
  config: ScannerConfig | null
  saving: boolean
  isDirty: boolean
  extraSaveFailed: boolean
  onSave: () => void

  running: boolean
  runNowError: string | null
  setRunNowError: (v: string | null) => void
  onRunNow: () => void

  dryRunUseUnsaved: boolean
  setDryRunUseUnsaved: (v: boolean) => void
  dryRunning: boolean
  onRunDryRun: () => void
  dryRunError: string | null
  setDryRunError: (v: string | null) => void

  handlesInput: string
  setHandlesInput: (v: string) => void
  handlesRunning: boolean
  onRunHandlesDryRun: () => void

  rateLimits: { limit: number; remaining: number; reset: string } | null
  now: number
}

// Bottom action row of the Bot Scanner settings card: save, run-now, dry-run
// (all accounts and by handle), and the API rate-limit meter.
export function ScannerActionRow(p: Props) {
  return (
    <div className="flex flex-col gap-2 pt-3 border-t border-gray-100">
      {p.scopeErrorBanner}
      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={p.onSave}
          disabled={p.saving || !p.isDirty}
          className="px-4 py-1.5 bg-indigo-600 text-white text-sm rounded-lg hover:bg-indigo-700 disabled:opacity-50"
        >
          {p.saving ? 'Saving…' : 'Save settings'}
        </button>
        {!p.isDirty && !p.saving && !p.extraSaveFailed && (
          <span className="text-xs text-gray-400">Nothing to save - no changes made</span>
        )}
        {p.extraSaveFailed && !p.saving && (
          <span className="text-xs text-red-500">Some settings failed to save — see the error above.</span>
        )}
      </div>
      {p.config?.last_run_at && (
        <span className="text-xs text-gray-400">
          Last scan: {p.config.last_run_checked ?? p.config.last_run_accounts_checked} checked
          {p.config.last_run_actioned != null ? `, ${p.config.last_run_actioned} actioned` : ''}
          {(p.config.last_run_ipqs_api_calls ?? 0) > 0 || (p.config.last_run_ipqs_cache_hits ?? 0) > 0
            ? ` · ${p.config.ip_reputation_vendor === 'abuseipdb' ? 'AbuseIPDB' : 'IPQS'} ${p.config.last_run_ipqs_api_calls} API / ${p.config.last_run_ipqs_cache_hits} cached`
            : ''}
        </span>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={p.onRunNow}
          disabled={p.running || p.config?.is_scanning || p.isDirty}
          className="px-4 py-1.5 bg-white border border-gray-200 text-sm rounded-lg hover:bg-gray-50 disabled:opacity-50"
        >
          {p.running || p.config?.is_scanning ? '⏳ Scanning…' : '▶ Run now'}
        </button>
        <span className="text-xs text-gray-500">
          {p.isDirty
            ? 'Save your settings first — run now uses saved settings, not unsaved changes.'
            : 'Runs the scanner and applies actions to real account data.'}
        </span>
      </div>
      {p.runNowError && (
        <div className="flex items-start justify-between gap-3 bg-red-50 border border-red-200 text-red-700 text-sm px-3 py-2 rounded-lg">
          <span><span className="font-semibold">Scan failed:</span> {p.runNowError}</span>
          <button onClick={() => p.setRunNowError(null)} className="text-xs text-red-400 hover:text-red-700 shrink-0">✕</button>
        </div>
      )}
      <div className="flex flex-col gap-3 mt-1 rounded-xl border border-amber-200 bg-amber-50/40 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-base leading-none">🧪</span>
            <div>
              <p className="text-sm font-semibold text-amber-800">Dry run</p>
              <p className="text-xs text-amber-700/80">Preview what the scanner would do — no changes are made.</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <label className="text-xs text-amber-700/80 font-medium">Use settings</label>
            <div className="flex rounded border border-amber-200 bg-white overflow-hidden text-xs">
              <button
                onClick={() => p.setDryRunUseUnsaved(false)}
                className={`px-2.5 py-1 ${!p.dryRunUseUnsaved ? 'bg-amber-100 font-medium text-amber-800' : 'text-gray-500 hover:bg-amber-50'}`}
              >
                Saved
              </button>
              {/* disabled:pointer-events-none lets the wrapper span receive
                  the hover so its title tooltip fires while the button is disabled. */}
              <span
                title={!p.isDirty ? 'No unsaved changes — edit settings above to enable' : undefined}
                className={!p.isDirty ? 'inline-block cursor-not-allowed' : 'inline-block'}
              >
                <button
                  onClick={() => p.setDryRunUseUnsaved(true)}
                  disabled={!p.isDirty}
                  className={`px-2.5 py-1 border-l border-amber-200 disabled:opacity-40 disabled:pointer-events-none ${p.dryRunUseUnsaved ? 'bg-amber-100 font-medium text-amber-800' : 'text-gray-500 hover:bg-amber-50'}`}
                >
                  Unsaved changes
                </button>
              </span>
            </div>
          </div>
        </div>
        <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2">
          <button
            onClick={p.onRunDryRun}
            disabled={p.dryRunning || p.config?.is_dry_running || p.config?.is_scanning}
            className="px-4 py-1.5 bg-white border border-amber-200 text-amber-700 text-sm rounded-lg hover:bg-amber-100 disabled:opacity-50 whitespace-nowrap"
          >
            {p.dryRunning ? '⏳ Running…' : '🧪 Dry run all'}
          </button>
          <span className="text-xs text-gray-500">
            {p.dryRunUseUnsaved
              ? 'Previews using your current unsaved changes — no changes will be made. Stop Forum Spam, Gravatar and Tor lookups run only if they are already saved as on.'
              : p.isDirty
                ? 'Previews using saved settings — unsaved edits above are ignored. Toggle to "Unsaved changes" to include them.'
                : 'Previews what the scanner would do against recent accounts — no changes will be made.'}
          </span>
          <button
            onClick={p.onRunHandlesDryRun}
            disabled={p.handlesRunning || p.handlesInput.trim().length === 0}
            className="px-4 py-1.5 bg-white border border-amber-200 text-amber-700 text-sm rounded-lg hover:bg-amber-100 disabled:opacity-50 whitespace-nowrap self-start"
          >
            {p.handlesRunning ? '⏳ Running…' : '🧪 Dry run handles'}
          </button>
          <div className="flex flex-col gap-1">
            <textarea
              value={p.handlesInput}
              onChange={(e) => p.setHandlesInput(e.target.value)}
              placeholder="alice, bob, @charlie (comma- or space-separated; up to 20)"
              rows={2}
              className="w-full text-sm border border-gray-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-1 focus:ring-amber-400 resize-y"
              disabled={p.handlesRunning}
            />
            <span className="text-xs text-gray-500">
              {p.dryRunUseUnsaved
                ? 'Scores specific accounts using your unsaved changes — no changes will be made. Stop Forum Spam, Gravatar and Tor lookups run only if they are already saved as on.'
                : p.isDirty
                  ? 'Scores by handle using saved settings — unsaved edits above are ignored.'
                  : 'Scores specific local accounts by handle — no changes will be made and the max-age filter is bypassed.'}
            </span>
          </div>
        </div>
        {p.dryRunError && (
          <div className="flex items-start justify-between gap-3 bg-red-50 border border-red-200 text-red-700 text-sm px-3 py-2 rounded-lg">
            <span><span className="font-semibold">Dry run failed:</span> {p.dryRunError}</span>
            <button onClick={() => p.setDryRunError(null)} className="text-xs text-red-400 hover:text-red-700 shrink-0">✕</button>
          </div>
        )}
      </div>
      {p.rateLimits && (
        <div className="pt-1">
          <div className="flex items-center gap-2.5">
            <div className="flex-1 h-1 bg-gray-200 rounded-full overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${
                  p.rateLimits.remaining < 50 ? 'bg-red-500' :
                  p.rateLimits.remaining < 150 ? 'bg-amber-400' :
                  'bg-gray-400'
                }`}
                style={{ width: `${((p.rateLimits.limit - p.rateLimits.remaining) / p.rateLimits.limit) * 100}%` }}
              />
            </div>
            <span className={`text-xs whitespace-nowrap ${p.rateLimits.remaining < 150 ? 'text-amber-600' : 'text-gray-400'}`}>
              {p.rateLimits.limit - p.rateLimits.remaining}/{p.rateLimits.limit} API requests · resets{' '}
              {formatTimeRemaining(new Date(p.rateLimits.reset), p.now)}
            </span>
          </div>
          {p.rateLimits.remaining < 150 && p.config?.enabled && (
            <p className="text-xs text-amber-600 mt-0.5">Budget near scanner threshold — scheduled scan may defer.</p>
          )}
        </div>
      )}
    </div>
  )
}
