import { useState, type ReactNode } from 'react'
import type { ScannerConfig } from './types.ts'
import { TimeRemaining } from '../../lib/TimeRemaining.tsx'
import { DryRunAdvanced } from './DryRunAdvanced.tsx'
import { Segmented } from './Segmented.tsx'
import { EMPTY_DRY_RUN_FILTER, describeTarget, filterError, isFilterActive, type DryRunFilterInput, type DryRunMode } from './dryRunFilter.ts'

interface Props {
  scopeErrorBanner: ReactNode
  instanceHost: string
  config: ScannerConfig | null
  saving: boolean
  isDirty: boolean
  extraSaveFailed: boolean
  // The settings request itself failed to send (network), so there's no error above to point to.
  saveUnreachable?: boolean
  onSave: () => void

  running: boolean
  runNowError: string | null
  setRunNowError: (v: string | null) => void
  onRunNow: () => void

  dryRunUseUnsaved: boolean
  // The time zone field as edited; an unsaved-changes preview reads signup days in it.
  unsavedTimezone: string | null
  setDryRunUseUnsaved: (v: boolean) => void
  dryRunning: boolean
  onRunDryRun: () => void
  dryRunError: string | null
  setDryRunError: (v: string | null) => void
  dryRunFilter: DryRunFilterInput
  setDryRunFilter: (v: DryRunFilterInput) => void

  handlesInput: string
  setHandlesInput: (v: string) => void
  handlesRunning: boolean
  onRunHandlesDryRun: () => void

  rateLimits: { limit: number; remaining: number; reset: string } | null
}

// Bottom action row of the Bot Scanner settings card: save, run-now, dry-run
// (newest 80, or filtered / by handle), and the API rate-limit meter.
export function ScannerActionRow(p: Props) {
  const [advanced, setAdvanced] = useState(() => isFilterActive(p.dryRunFilter, p.instanceHost) || p.handlesInput !== '')
  const [mode, setMode] = useState<DryRunMode>(() => p.handlesInput !== '' ? 'handles' : 'filters')
  const byHandles = advanced && mode === 'handles'
  const busy = p.dryRunning || p.handlesRunning
  // Only while changes remain: a save whose answer was lost may still have landed.
  const unreachable = !!p.saveUnreachable && p.isDirty && !p.saving
  // Handle lookups never take the scan lock, so only their own run blocks them.
  const blocked = byHandles
    ? p.handlesRunning || p.handlesInput.trim() === ''
    : p.dryRunning || !!p.config?.is_dry_running || !!p.config?.is_scanning || filterError(p.dryRunFilter, p.instanceHost) != null

  // Hiding the advanced options resets them, so nothing hidden narrows a dry run.
  const toggleAdvanced = () => {
    if (advanced) {
      p.setDryRunFilter(EMPTY_DRY_RUN_FILTER)
      p.setHandlesInput('')
      setMode('filters')
    }
    setAdvanced(!advanced)
  }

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
        {unreachable && (
          <span className="text-xs text-red-500">Couldn't reach the server, so your changes aren't saved. Try again.</span>
        )}
        {p.extraSaveFailed && !unreachable && !p.saving && (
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
            <Segmented
              label="Use settings"
              value={p.dryRunUseUnsaved ? 'unsaved' : 'saved'}
              onChange={(v) => p.setDryRunUseUnsaved(v === 'unsaved')}
              options={[
                { value: 'saved', label: 'Saved' },
                {
                  value: 'unsaved', label: 'Unsaved changes', disabled: !p.isDirty,
                  title: !p.isDirty ? 'No unsaved changes — edit settings above to enable' : undefined,
                },
              ]}
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <button
            onClick={byHandles ? p.onRunHandlesDryRun : p.onRunDryRun}
            disabled={blocked}
            className="px-4 py-1.5 bg-white border border-amber-200 text-amber-700 text-sm rounded-lg hover:bg-amber-100 disabled:opacity-50 whitespace-nowrap"
          >
            {(byHandles ? p.handlesRunning : p.dryRunning) ? '⏳ Running…' : '🧪 Dry run'}
          </button>
          <span className="flex-1 min-w-[12rem] text-xs text-gray-500">
            Scores {byHandles ? 'the handles listed below, of any age' : describeTarget(p.dryRunFilter, p.instanceHost)} — no changes will be made.
            {p.dryRunUseUnsaved
              ? ' Uses your unsaved changes; Stop Forum Spam, Gravatar and Tor lookups run only if they are already saved as on.'
              : p.isDirty
                ? ' Uses saved settings — unsaved edits above are ignored. Toggle to "Unsaved changes" to include them.'
                : ''}
          </span>
        </div>
        <button
          type="button"
          onClick={toggleAdvanced}
          disabled={busy}
          aria-expanded={advanced}
          className="self-start text-xs text-amber-700 hover:text-amber-900 disabled:opacity-50"
        >
          {advanced ? '▾ Hide advanced options' : '▸ Advanced options'}
        </button>
        {advanced && (
          <DryRunAdvanced
            mode={mode}
            setMode={setMode}
            filter={p.dryRunFilter}
            setFilter={p.setDryRunFilter}
            handlesInput={p.handlesInput}
            setHandlesInput={p.setHandlesInput}
            disabled={busy}
            timezone={p.dryRunUseUnsaved ? p.unsavedTimezone : p.config?.timezone ?? null}
            host={p.instanceHost}
          />
        )}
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
              <TimeRemaining until={new Date(p.rateLimits.reset)} />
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
