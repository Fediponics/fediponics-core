import { useEffect, useState, useCallback, useRef } from 'react'
import { apiFetch, onRateLimitUpdate, elevationUrl } from '../lib/api.ts'
import { formatDateTime } from '../lib/formatDate.ts'
import { useIsFuture } from '../lib/useIsFuture.ts'
import { tokenHasAnyWriteScope } from '../../shared/scope.ts'
import type { ScannerConfig, WebhookInfo, ScanRunResult } from './scanner/types.ts'
import { EMPTY_DRY_RUN_FILTER, dryRunQuery, type DryRunFilterInput } from './scanner/dryRunFilter.ts'
import { instanceHost } from '../../shared/dry-run-filter.ts'
import { TimezoneSelect } from './scanner/TimezoneSelect.tsx'
import { ThresholdSlider } from './scanner/ThresholdSlider.tsx'
import { ScanResultPanel } from './scanner/ScanResultPanel.tsx'
import { ScoringTestsSection } from './scanner/ScoringTestsSection.tsx'
import { ScannerKeySection } from './scanner/ScannerKeySection.tsx'
import type { ScannerKeyTokenInfo } from './scanner/ScannerKeySection.tsx'
import { TriggerModeSection } from './scanner/TriggerModeSection.tsx'
import { OrphanTokenBanner } from './scanner/OrphanTokenBanner.tsx'
import { IpqsConfigSection } from './scanner/IpqsConfigSection.tsx'
import { useScannerFormState } from './scanner/useScannerFormState.ts'
import { useApiKeyState } from './scanner/useApiKeyState.ts'
import { ScannerStatusBanners } from './scanner/ScannerStatusBanners.tsx'
import { ScannerActionRow } from './scanner/ScannerActionRow.tsx'
import { SIGNAL_FOCUS_PARAM, signalFilterText, ipqsSigs } from './scanner/scoring-signal-defs.ts'
import { SuspendWarningModal } from './scanner/SuspendWarningModal.tsx'
import { RejectWarningModal, ApproveWarningModal, RejectUnavailableModal } from './scanner/RejectWarningModal.tsx'
import { registrationModeOf, type RegistrationMode } from '../../shared/registration-mode.ts'
import { PendingRejectSlider } from './scanner/PendingRejectSlider.tsx'
import { getScannerExtraSections, getScannerExtraSearch, getScannerEnableNotices, type ScannerExtraSection, type ScannerExtraSectionHandle } from '../lib/scannerExtraSections.tsx'
import SharedSignalsStatus from './scanner/SharedSignalsStatus.tsx'
import { DEFAULT_ACTION_MESSAGES, ACTION_MESSAGE_MAX_LENGTH } from '../../shared/scanner-defaults.ts'
import { validateRegexGroup, MAX_REGEX_LINES } from '../../shared/scanner-regex.ts'
import type { ClientEntitlements } from '../auth-types.ts'

// Local, not shared from src/saas/shared/entitlements.ts (self-hosted has no SaaS module).
const DEFAULT_SCAN_INTERVAL_OPTIONS = [5, 10, 15, 20, 30, 60, 90, 120]

export default function BotScannerTab({ instanceUrl, appRole, currentUsername = null, entitlements }: { instanceUrl: string; appRole: 'owner' | 'admin' | 'user'; currentUsername?: string | null; entitlements?: ClientEntitlements }) {
  const scanIntervalFloor = entitlements?.scanIntervalFloorMinutes ?? 1
  const customListsLocked = entitlements?.customLists === false
  const [config, setConfig] = useState<ScannerConfig | null>(null)
  // Full choice set, including below-floor ones (IntervalSelect renders those
  // locked, not hidden). Always includes the floor and current value too, in
  // case either isn't a fixed option.
  const intervalOptions = Array.from(new Set([
    scanIntervalFloor,
    ...DEFAULT_SCAN_INTERVAL_OPTIONS,
    ...(config ? [config.interval_minutes] : []),
  ])).sort((a, b) => a - b)
  const [loadingConfig, setLoadingConfig] = useState(true)
  const [saving, setSaving] = useState(false)
  const [running, setRunning] = useState(false)
  const [runNowError, setRunNowError] = useState<string | null>(null)
  const [dryRunning, setDryRunning] = useState(false)
  const [dryRunUseUnsaved, setDryRunUseUnsaved] = useState(false)
  const [dryRunError, setDryRunError] = useState<string | null>(null)
  const [dryRunFilter, setDryRunFilter] = useState<DryRunFilterInput>(EMPTY_DRY_RUN_FILTER)
  const [handlesInput, setHandlesInput] = useState('')
  const [handlesRunning, setHandlesRunning] = useState(false)
  const [lastResult, setLastResult] = useState<ScanRunResult | null>(null)
  const resultPanelRef = useRef<HTMLDivElement>(null)
  const [rateLimits, setRateLimits] = useState<{ limit: number; remaining: number; reset: string } | null>(null)

  useEffect(() => {
    if (lastResult !== null) {
      resultPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }, [lastResult])

  // "Filter checks" query, shared by every section that holds checks. A
  // stats-page signal link (?signal=<key>) pre-fills it; once the matching
  // row has rendered (some sections load async) we scroll to it.
  const [focusSignal] = useState(() => new URLSearchParams(window.location.search).get(SIGNAL_FOCUS_PARAM))
  const focusFilter = focusSignal ? signalFilterText(focusSignal) : null
  const [filterText, setFilterText] = useState(focusFilter ?? '')
  useEffect(() => {
    if (loadingConfig || !focusFilter) return
    let tries = 0
    const tryScroll = (last: boolean) => {
      // Rows tagged with their signal key win: two checks can share a label.
      const marks = [...document.querySelectorAll('mark')]
      const el = [...document.querySelectorAll('[data-signal-key]')].find((e) => e.getAttribute('data-signal-key') === focusSignal)
        ?? marks.find((m) => m.parentElement?.textContent === focusFilter)
        ?? (last ? marks[0] : undefined)
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      return !!el
    }
    if (tryScroll(false)) return
    const t = setInterval(() => {
      tries++
      if (tryScroll(tries >= 20) || tries >= 20) clearInterval(t)
    }, 150)
    return () => clearInterval(t)
  }, [loadingConfig, focusFilter, focusSignal])

  useEffect(() => onRateLimitUpdate(setRateLimits), [])
  // Re-renders once when the pause ends, so the paused banner clears; the
  // countdowns tick themselves (TimeRemaining).
  const isRateLimited = useIsFuture(config?.rate_limited_until ? Date.parse(config.rate_limited_until) : null)
  const [actionMessagesOpen, setActionMessagesOpen] = useState(false)
  const [unavailableAction, setUnavailableAction] = useState<'reject' | 'approve' | null>(null)
  // 'unknown' (lookup failed) doesn't block: with no queue, neither ever fires.
  const [registrationMode, setRegistrationMode] = useState<RegistrationMode>('unknown')
  useEffect(() => {
    apiFetch('/api/v2/instance', { silent: true })
      .then((r) => r.ok ? r.json() : null)
      // The proxy returns Mastodon's instance JSON unwrapped.
      .then((json) => setRegistrationMode(registrationModeOf(json)))
      .catch(() => {})
  }, [instanceUrl])
  // Closed sign-ups still queue invitees that need approval.
  const rejectUnavailable = registrationMode === 'open'
  const [guideOpen, setGuideOpen] = useState(() => {
    try { return localStorage.getItem('botScanner.guideSeen') !== '1' } catch { return true }
  })

  const [scannerNotice, setScannerNotice] = useState<{ disabled: boolean; message: string } | null>(null)
  useEffect(() => {
    apiFetch('/api/app/scanner-notice')
      .then(r => r.ok ? r.json() : null)
      .then((d: { disabled: boolean; message: string } | null) => { if (d) setScannerNotice(d) })
      .catch(() => {})
  }, [])

  // Scanner token state
  const [tokenInfo, setTokenInfo] = useState<ScannerKeyTokenInfo | null>(null)
  const [tokenSaving, setTokenSaving] = useState(false)
  const [tokenSectionOpen, setTokenSectionOpen] = useState(false)

  const fetchTokenInfo = useCallback(async () => {
    const res = await apiFetch('/api/scanner/token')
    if (res.ok) setTokenInfo(await res.json())
  }, [])

  const setPreferredToken = async (tokenId: string | null) => {
    setTokenSaving(true)
    const res = await apiFetch('/api/scanner/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token_id: tokenId }),
    })
    if (res.ok) setTokenInfo(await res.json())
    setTokenSaving(false)
  }

  // Webhook status: read-only here (the shared URL/secret setup lives under
  // Settings, see settings/WebhookSection.tsx); this just needs to know
  // whether it's active, for the "Automatic scanning" status copy below and
  // TriggerModeSection's status line.
  const [webhookInfo, setWebhookInfo] = useState<WebhookInfo | null>(null)

  const fetchWebhookInfo = useCallback(async () => {
    const res = await apiFetch('/api/webhook/status')
    if (res.ok) setWebhookInfo(await res.json() as WebhookInfo)
  }, [])

  // IPQS and AbuseIPDB API key state. Vendor selection and the per-vendor
  // "enabled" toggle are staged through useScannerFormState + main /config
  // save — only the secret key itself goes through these dedicated endpoints.
  const ipqs = useApiKeyState('/api/scanner/ipqs-key')
  const abuseipdb = useApiKeyState('/api/scanner/abuseipdb-key')

  // Form state
  const form = useScannerFormState()
  const ladderEnabled = form.silenceEnabled || form.freezeEnabled || form.suspendEnabled
  const { rejectEnabled, approveEnabled } = form
  const pendingRulesOn = rejectEnabled || approveEnabled
  // The lowest enabled ladder step an approve would run straight into.
  const approveOverlap = !approveEnabled ? undefined : [
    { on: form.silenceEnabled, score: form.silenceThreshold, label: 'limited' },
    { on: form.freezeEnabled, score: form.freezeThreshold, label: 'frozen' },
    { on: form.suspendEnabled, score: form.suspendThreshold, label: 'suspended' },
  ].find((step) => step.on && step.score <= form.approveThreshold)
  const syncFormRef = useRef(true)
  const configRef = useRef<ScannerConfig | null>(null)
  const formRef = useRef(form)
  useEffect(() => { formRef.current = form })

  // fetchState is a stable useCallback; alias to plain identifiers so the mount
  // effect can depend on them without listing the whole ipqs/abuseipdb objects,
  // which are re-created each render and would re-run the effect (and its
  // EventSource setup) every time.
  const fetchIpqsState = ipqs.fetchState
  const fetchAbuseipdbState = abuseipdb.fetchState

  useEffect(() => {
    fetchIpqsState()
    fetchAbuseipdbState()
    fetchWebhookInfo()
    fetchTokenInfo()

    const es = new EventSource('/api/scanner/stream')
    es.onmessage = (e: MessageEvent<string>) => {
      let data: ScannerConfig
      try {
        const parsed = JSON.parse(e.data) as { _type?: string } & ScannerConfig
        if (parsed._type && parsed._type !== 'scanner_state') return
        data = parsed
      } catch (err) {
        console.warn('BotScanner SSE: malformed event payload', err)
        return
      }
      const prevConfig = configRef.current
      // Switching the scanner on or running a scan can choose its account.
      if (prevConfig && data.scanner_token_id !== undefined && data.scanner_token_id !== prevConfig.scanner_token_id) {
        fetchTokenInfo()
      }
      const next = prevConfig ? { ...prevConfig, ...data } : data
      configRef.current = next
      setConfig(next)
      const formWasClean = !prevConfig || !formRef.current.computeIsDirty(prevConfig)
      if (syncFormRef.current || formWasClean) {
        syncFormRef.current = false
        formRef.current.syncForm(next)
      }
      setLoadingConfig(false)
    }
    return () => es.close()
  }, [fetchIpqsState, fetchAbuseipdbState, fetchWebhookInfo, fetchTokenInfo])

  const clearOrphanTokens = async () => {
    await apiFetch('/api/scanner/clear-orphan-tokens', { method: 'POST' })
  }

  const toggleEnabled = async () => {
    if (!config) return
    setSaving(true)
    await apiFetch('/api/scanner/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: !config.enabled }),
    })
    setSaving(false)
  }

  const togglePublicProfile = async () => {
    if (!config) return
    setSaving(true)
    await apiFetch('/api/scanner/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ public_scanner_profile: !config.public_scanner_profile }),
    })
    setSaving(false)
  }

  const saveSettings = async () => {
    const enabledThresholds = [
      form.silenceEnabled && form.silenceThreshold,
      form.freezeEnabled && form.freezeThreshold,
      form.suspendEnabled && form.suspendThreshold,
    ].filter((v): v is number => v !== false)
    for (let i = 1; i < enabledThresholds.length; i++) {
      if (enabledThresholds[i] <= enabledThresholds[i - 1]) {
        alert('Enabled thresholds must be in ascending order: silence < freeze < suspend')
        return
      }
    }
    for (const group of form.customKeywordGroups) {
      if (!group.useRegex) continue
      const v = validateRegexGroup(group.words)
      if (v.tooManyLines) {
        alert(`"${group.label}" has ${group.words.length} regex patterns, over the limit of ${MAX_REGEX_LINES}. Remove some before saving.`)
        return
      }
      if (v.lineIssues.length > 0) {
        alert(`"${group.label}" has an invalid regex pattern (line ${v.lineIssues[0].line + 1}: ${v.lineIssues[0].message}). Fix it before saving.`)
        return
      }
      if (v.programTooLarge) {
        alert(`"${group.label}"'s combined regex pattern is too complex. Simplify or remove some patterns before saving.`)
        return
      }
    }
    setSaving(true)
    setExtraSaveFailed(false)
    // Arm the form re-sync before issuing the request. The server broadcasts
    // the new config over SSE before sending the JSON response, and the two
    // can arrive in either order at the client — if the SSE event wins the
    // race, the handler still needs to see syncFormRef === true.
    syncFormRef.current = true
    // silent: this route renders its own inline scope-error banner with a
    // "Grant write access" link — suppress apiFetch's confirm dialog so the
    // user doesn't see both a modal AND the inline banner at once.
    const res = await apiFetch('/api/scanner/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(form.buildPayload()),
      silent: true,
    })
    if (res.ok) {
      form.setScopeError(null)
    } else {
      syncFormRef.current = false
      if (res.status === 400 || res.status === 403) {
        const body = await res.json().catch(() => ({}))
        if (body?.code === 'missing_admin_write_scope') {
          form.setScopeError(body.detail ?? body.error)
        }
      }
    }
    // Persist any registered extra sections (e.g. SaaS cross-instance
    // signals) too — independent endpoints, independent of /config above.
    // Surface a failure so the shared button doesn't silently succeed.
    const extraResults = await Promise.all([...extraHandlesRef.current.values()].map((h) => h.save()))
    setExtraSaveFailed(extraResults.some((ok) => !ok))
    setSaving(false)
  }

  const clearAlerts = async () => {
    await apiFetch('/api/scanner/clear-alerts', { method: 'POST' })
  }

  const runNow = async () => {
    setRunning(true)
    setLastResult(null)
    setRunNowError(null)
    const res = await apiFetch('/api/scanner/run', { method: 'POST' })
    const data = await res.json() as ScanRunResult
    if (!res.ok) { setRunNowError(data.error ?? 'Scan failed') }
    else if (data.error) { setRunNowError(data.error) }
    setRunning(false)
  }

  const runDryRun = async () => {
    setDryRunning(true)
    setLastResult(null)
    setDryRunError(null)
    const query = dryRunQuery(dryRunFilter)
    const res = dryRunUseUnsaved
      ? await apiFetch(`/api/scanner/preview?${query}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(form.buildPayload()),
        })
      : await apiFetch(`/api/scanner/run?${query}`, { method: 'POST' })
    const data = await res.json() as ScanRunResult
    if (!res.ok) setDryRunError(data.error ?? 'Dry run failed')
    else if (data.error) setDryRunError(data.error)
    else setLastResult(data)
    setDryRunning(false)
  }

  const runHandlesDryRun = async () => {
    const handles = handlesInput.split(/[\s,]+/).map((h) => h.trim()).filter((h) => h.length > 0)
    if (handles.length === 0) return
    setHandlesRunning(true)
    setLastResult(null)
    setDryRunError(null)
    const body = dryRunUseUnsaved
      ? { handles, config: form.buildPayload() }
      : { handles }
    const res = await apiFetch('/api/scanner/run-handles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await res.json() as ScanRunResult
    if (!res.ok) setDryRunError(data.error ?? 'Handle dry run failed')
    else if (data.error) setDryRunError(data.error)
    else setLastResult(data)
    setHandlesRunning(false)
  }

  // Deployment-specific extra sections register imperative save handles here so
  // they participate in the single "Save settings" button below. Keyed by the
  // section's component identity (stable across renders) rather than array
  // position, so the wiring can't desync if the list ever changes.
  const extraHandlesRef = useRef<Map<ScannerExtraSection, ScannerExtraSectionHandle>>(new Map())
  const extraRegisterRef = useRef<Map<ScannerExtraSection, (h: ScannerExtraSectionHandle | null) => void>>(new Map())
  const [extraDirty, setExtraDirty] = useState(false)
  const [extraSaveFailed, setExtraSaveFailed] = useState(false)
  // Lazily builds a stable `register` callback per extra Section so
  // children get a stable identity across renders. React Compiler's
  // static analysis can't model this imperative handle registry (the ref
  // bookkeeping is deferred to child callbacks, never executed during
  // render) — the call site is annotated.
  const makeExtraRegister = (Section: ScannerExtraSection) => {
    let fn = extraRegisterRef.current.get(Section)
    if (!fn) {
      fn = (handle: ScannerExtraSectionHandle | null) => {
        if (handle) extraHandlesRef.current.set(Section, handle)
        else extraHandlesRef.current.delete(Section)
        setExtraDirty([...extraHandlesRef.current.values()].some((h) => h.isDirty))
      }
      extraRegisterRef.current.set(Section, fn)
    }
    return fn
  }

  const isDirty = form.computeIsDirty(config) || extraDirty

  useEffect(() => {
    if (!isDirty) setDryRunUseUnsaved(false)
  }, [isDirty])

  if (loadingConfig) return <div className="text-center py-12 text-gray-400">Loading...</div>

  const isActivelyScanning = config?.is_scanning || running || dryRunning || config?.is_dry_running
  const rateLimitedUntil = config?.rate_limited_until ? new Date(config.rate_limited_until) : null

  // Warn when the scanner's *selected* token can't perform the writes the
  // scanner needs. Distinct from the session's scope (sidebar badge): the
  // scanner uses its chosen account (getScannerToken), which
  // may belong to a different user than the one currently logged in.
  const currentScannerToken = tokenInfo?.current_token_id != null
    ? tokenInfo.available.find(t => t.id === tokenInfo.current_token_id) ?? null
    : null
  const scannerHasWrite = currentScannerToken ? tokenHasAnyWriteScope(currentScannerToken.scope) : null
  const writeCapableAvailable = (tokenInfo?.available ?? []).some(t => tokenHasAnyWriteScope(t.scope))

  const scopeErrorBanner = form.scopeError ? (
    <div className="px-3 py-2.5 bg-red-50 border border-red-300 rounded-lg flex items-start gap-2">
      <span className="text-red-500 text-base leading-none mt-0.5 shrink-0">⚠</span>
      <div className="flex-1">
        <p className="text-xs font-medium text-red-700">{form.scopeError}</p>
        <a
          href={elevationUrl()}
          className="text-xs font-semibold text-red-800 underline hover:text-red-900 mt-1 inline-block"
        >
          Grant write access →
        </a>
      </div>
    </div>
  ) : null

  const enableNotices = getScannerEnableNotices()

  // Built here (not inline in JSX) so the ref-backed register cache has a clean
  // statement to annotate: React Compiler can't model this imperative handle
  // registry, but the ref use is deferred to child callbacks, never render.
  // eslint-disable-next-line react-hooks/refs
  const extraSections = getScannerExtraSections().map((Section, i) => (
    <Section key={i} instanceUrl={instanceUrl} appRole={appRole} register={makeExtraRegister(Section)} filterText={filterText} />
  ))

  // Checks outside ScoringTestsSection that the filter box also covers:
  // extra sections, plus vendor checks while they're shown.
  const vendorChecksShown = form.ipVendor === 'ipqs' ? ipqs.hasKey && form.ipqsEnabled : abuseipdb.hasKey && form.abuseipdbEnabled
  const extraSearch = [
    ...getScannerExtraSearch(),
    ...(vendorChecksShown ? [{ title: 'IP reputation integration', signals: ipqsSigs(form.ipVendor) }] : []),
  ]

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <h2 className="text-xl font-bold text-gray-900">Bot Scanner</h2>
        {isActivelyScanning ? (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-blue-100 text-blue-700 ring-1 ring-blue-200">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-blue-500" />
            </span>
            Scanning…
          </span>
        ) : config?.enabled ? (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-green-100 text-green-700 ring-1 ring-green-200">
            <span className="inline-flex rounded-full h-2 w-2 bg-green-500" />
            Running
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-gray-100 text-gray-500 ring-1 ring-gray-200">
            <span className="inline-flex rounded-full h-2 w-2 bg-gray-400" />
            Stopped
          </span>
        )}
        {!guideOpen && (
          <button
            onClick={() => setGuideOpen(true)}
            className="ml-auto text-xs text-indigo-400 hover:text-indigo-600"
          >
            ? Quick start guide
          </button>
        )}
      </div>

      <ScannerStatusBanners
        scannerNotice={scannerNotice}
        scannerHasWrite={scannerHasWrite}
        tokenUsername={tokenInfo?.username ?? null}
        currentUsername={currentUsername}
        configEnabled={config?.enabled ?? false}
        writeCapableAvailable={writeCapableAvailable}
        isRateLimited={isRateLimited}
        rateLimitedUntil={rateLimitedUntil}
        onClearAlerts={clearAlerts}
      />

      {/* Scan alerts — real errors and service warnings */}
      {(
        (config?.last_run_error && !isRateLimited)
        || (config?.last_run_service_errors && config.last_run_service_errors.length > 0)
        || (config?.last_run_warnings && config.last_run_warnings.length > 0)
      ) && (
        <div className="rounded-xl border border-gray-200 overflow-hidden">
          <div className="flex items-center justify-between px-4 py-2 bg-gray-50 border-b border-gray-200">
            <span className="text-xs text-gray-500">
              {config?.last_run_at ? `From scan on ${formatDateTime(new Date(config.last_run_at))}` : 'From last scan'}
            </span>
            <button onClick={clearAlerts} className="text-xs text-gray-400 hover:text-gray-700">
              ✕ Clear
            </button>
          </div>
          {config?.last_run_error && !isRateLimited && (
            <div className="bg-red-50 text-red-700 text-sm px-4 py-3 border-b border-gray-100">
              <span className="font-semibold">Scanner error:</span> {config.last_run_error}
            </div>
          )}
          {config?.last_run_service_errors?.map((err, i) => (
            <div key={i} className="bg-amber-50 text-amber-700 text-sm px-4 py-2.5 border-b border-amber-100 last:border-b-0">
              {err}
            </div>
          ))}
          {config?.last_run_warnings?.map((warning, i) => (
            <div key={`w-${i}`} className="bg-amber-50 text-amber-700 text-sm px-4 py-2.5 border-b border-amber-100 last:border-b-0">
              {warning}
            </div>
          ))}
        </div>
      )}

      {/* Quick start guide */}
      {guideOpen && (
        <div className="bg-indigo-50 border border-indigo-100 rounded-xl p-5">
          <div className="flex items-center justify-between mb-3">
            <p className="text-xs font-semibold text-indigo-500 uppercase tracking-wide">Quick start</p>
            <button
              onClick={() => { setGuideOpen(false); try { localStorage.setItem('botScanner.guideSeen', '1') } catch { /* ignore */ } }}
              className="text-xs text-indigo-400 hover:text-indigo-600"
            >
              Dismiss
            </button>
          </div>
          <ol className="space-y-2">
            {[
              'Run a dry run to preview what the scanner would do without making any changes.',
              'Adjust the thresholds to best fit the results for your instance.',
              'When ready, use Run Now to apply those actions for real.',
              'Finally, turn on automatic scanning to keep checking new accounts going forward.',
            ].map((step, i) => (
              <li key={i} className="flex items-start gap-3">
                <span className="shrink-0 w-5 h-5 rounded-full bg-indigo-200 text-indigo-700 text-xs font-bold flex items-center justify-center mt-0.5">{i + 1}</span>
                <span className="text-sm text-indigo-800">{step}</span>
              </li>
            ))}
          </ol>
        </div>
      )}

      {/* Orphan token banner — lifted out of TokenStorageSection so it's
          always visible when ephemeral mode is on + stale tokens exist,
          regardless of whether the storage panel inside Trigger mode is
          open. Renders null when count is 0. */}
      <OrphanTokenBanner count={config?.orphan_token_count ?? 0} onClear={clearOrphanTokens} />

      {/* Enable toggle card. A deployment's notice joins onto its bottom edge. */}
      <div>
        <div className={`bg-white border p-5 transition-colors ${enableNotices.length > 0 ? 'rounded-t-xl' : 'rounded-xl'} ${config?.enabled ? 'border-green-200' : 'border-gray-200'}`}>
          <div className="flex items-center gap-3">
            <button
              onClick={toggleEnabled}
              disabled={saving || form.ephemeralTokenMode}
              title={form.ephemeralTokenMode ? 'Disabled in ephemeral mode — see below' : undefined}
              className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                config?.enabled ? 'bg-green-500' : 'bg-gray-200'
              }`}
            >
              <span
                className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                  config?.enabled ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
            <div>
              <p className="font-semibold text-gray-900">Automatic scanning</p>
              <p className="text-xs text-gray-500 mt-0.5">
                {webhookInfo?.webhook_active && !form.intervalEnabled
                  ? 'Scores new accounts immediately when Mastodon pushes an account.created webhook.'
                  : 'Periodically checks the 80 newest local accounts and scores them for bot-like signals.'}
                {config?.enabled
                  ? config.last_run_at
                    ? ` Last run: ${formatDateTime(new Date(config.last_run_at))}`
                    : ' Running now for the first time…'
                  : ' Currently stopped.'}
              </p>
              {form.ephemeralTokenMode && (
                <p className="text-xs text-indigo-700 mt-1">
                  Disabled while ephemeral mode is on — there's no long-lived token for a scheduler or webhook to use.
                  Trigger scans externally via the bot-scanner API instead.
                </p>
              )}
            </div>
          </div>
        </div>
        {enableNotices.map((Notice, i) => (
          <Notice
            key={i}
            scannerEnabled={Boolean(config?.enabled)}
            showChecks={(query) => {
              setFilterText(query)
              document.getElementById('scanner-extra-sections')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
            }}
          />
        ))}
      </div>

      {/* Settings card */}
      <div className="bg-white border border-gray-200 rounded-xl p-5 space-y-3">

        {/* Scanner key — shows which Mastodon account the scanner runs as */}
        {tokenInfo && (
          <ScannerKeySection
            tokenInfo={tokenInfo}
            tokenSaving={tokenSaving}
            onSetPreferred={setPreferredToken}
            open={tokenSectionOpen}
            onOpenChange={setTokenSectionOpen}
            ephemeralTokenMode={form.ephemeralTokenMode}
          />
        )}

        {/* Trigger mode — gear icon in header reveals token storage radios.
            When ephemeral is on, swaps interval/webhook toggles for API docs. */}
        <TriggerModeSection
          intervalEnabled={form.intervalEnabled} setIntervalEnabled={form.setIntervalEnabled}
          intervalMin={form.intervalMin} setIntervalMin={form.setIntervalMin}
          intervalOptions={intervalOptions}
          intervalFloorMinutes={scanIntervalFloor}
          maxAccountAgeDays={form.maxAccountAgeDays} setMaxAccountAgeDays={form.setMaxAccountAgeDays}
          webhookActive={webhookInfo?.webhook_active ?? false}
          webhookScanningLocked={entitlements?.webhookScanning === false}
          automaticScanningEnabled={config?.enabled ?? false}
          ephemeralTokenMode={form.ephemeralTokenMode}
          setEphemeralTokenMode={(v: boolean) => {
            form.setEphemeralTokenMode(v)
            if (v) form.setIntervalEnabled(false)
          }}
        />

        <div className="flex gap-4 pt-1 border-t border-gray-100" />

        {/* Threshold toggles + slider */}
        <div className="pt-3 border-t border-gray-100">
          {(() => {
            // One switch; `blocked` dims it and routes the click to an explanation instead.
            const toggle = (key: string, label: string, on: boolean, onClick: () => void, onBg: string, onText: string, blocked = false) => (
              <div key={key} className="flex items-center gap-2" title={blocked ? 'Needs sign-up approvals turned on in Mastodon — click for details' : undefined}>
                <button
                  onClick={onClick}
                  aria-disabled={blocked}
                  className={`relative inline-flex h-5 w-8 items-center rounded-full transition-colors shrink-0 ${on ? onBg : 'bg-gray-200'} ${blocked ? 'opacity-50 cursor-help' : ''}`}
                >
                  <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${on ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
                </button>
                <label className={`text-xs font-medium ${on ? onText : 'text-gray-400'}`}>{label}</label>
              </div>
            )
            // Turning approve/reject on is blocked without an approval queue; turning one off never is.
            const pendingToggle = (action: 'approve' | 'reject', label: string, on: boolean, onToggle: () => void, onBg: string, onText: string) => {
              const blocked = rejectUnavailable && !on
              return toggle(action, label, on, () => blocked ? setUnavailableAction(action) : onToggle(), onBg, onText, blocked)
            }
            const pill = (text: string, cls: string) => (
              <span className={`inline-flex items-center rounded-full font-semibold text-xs px-2 py-0.5 ${cls}`}>{text}</span>
            )
            // Without an approval queue the pending group can never apply; it stays
            // only while one of its rules is still on, so it can be turned off.
            const showPending = !rejectUnavailable || pendingRulesOn
            return (
              <div className="space-y-1">
                {/* Accounts awaiting approval: approve / reject */}
                {showPending && <div className={`border-l-2 pl-3 ${pendingRulesOn ? 'border-violet-200' : 'border-gray-100'}`}>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    {pill('Awaiting approval', pendingRulesOn ? 'bg-violet-100 text-violet-700' : 'bg-gray-100 text-gray-500')}
                    {pendingToggle('approve', 'Approve', approveEnabled, form.toggleApprove, 'bg-emerald-500', 'text-emerald-700')}
                    {pendingToggle('reject', 'Reject', rejectEnabled, form.toggleReject, 'bg-violet-500', 'text-violet-700')}
                  </div>
                  <p className="text-xs text-gray-500 mt-1">
                    {!pendingRulesOn
                      ? 'Off: accounts awaiting approval follow the line below, like every other account.'
                      : approveEnabled && rejectEnabled
                        ? 'Approved at or below the green score, rejected at or above the purple one; in between, left in the queue for a moderator.'
                        : approveEnabled
                          ? 'Approved at or below this score; above it, left in the queue for a moderator.'
                          : 'Rejected at or above this score; below it, left in the queue for a moderator.'}
                  </p>
                  {pendingRulesOn && (
                    <PendingRejectSlider
                      rejectEnabled={rejectEnabled} rejectThreshold={form.rejectThreshold} setRejectThreshold={form.setRejectThreshold}
                      approveEnabled={approveEnabled} approveThreshold={form.approveThreshold} setApproveThreshold={form.setApproveThreshold}
                    />
                  )}
                  {approveOverlap && (
                    <p className="text-xs text-amber-700 mt-1">
                      An account approved at {approveOverlap.score}–{form.approveThreshold} is then {approveOverlap.label} straight away.
                      Set approve below {approveOverlap.score} to avoid that.
                    </p>
                  )}
                </div>}
                {pendingRulesOn && <p className="text-[11px] text-gray-400 pl-3">↓ once the account is approved</p>}
                {/* Approved accounts (or every account, with no pending rules): silence / freeze / suspend */}
                <div className={showPending ? `border-l-2 pl-3 ${pendingRulesOn ? 'border-emerald-200' : 'border-gray-100 pt-2'}` : ''}>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    {/* The pill only distinguishes this group from the pending one. */}
                    {showPending && (pendingRulesOn ? pill('Approved', 'bg-emerald-100 text-emerald-700') : pill('All accounts', 'bg-gray-100 text-gray-600'))}
                    {toggle('silence', 'Silence/limit', form.silenceEnabled, form.toggleSilence, 'bg-orange-400', 'text-orange-600')}
                    {toggle('freeze', 'Freeze', form.freezeEnabled, form.toggleFreeze, 'bg-yellow-400', 'text-yellow-600')}
                    {toggle('suspend', 'Suspend', form.suspendEnabled, form.toggleSuspend, 'bg-red-400', 'text-red-600')}
                  </div>
                  {pendingRulesOn && (
                    <p className="text-xs text-gray-500 mt-1">
                      {ladderEnabled
                        ? 'Silenced, frozen or suspended by score, including on later rescans.'
                        : 'All off: approved accounts are left alone.'}
                    </p>
                  )}
                  {/* With only pending rules on, this slider would be all "No action" — hide it. */}
                  {(ladderEnabled || !pendingRulesOn) && (
                    <ThresholdSlider
                      silenceThreshold={form.silenceThreshold} setSilenceThreshold={form.setSilenceThreshold} silenceEnabled={form.silenceEnabled}
                      freezeThreshold={form.freezeThreshold} setFreezeThreshold={form.setFreezeThreshold} freezeEnabled={form.freezeEnabled}
                      suspendThreshold={form.suspendThreshold} setSuspendThreshold={form.setSuspendThreshold} suspendEnabled={form.suspendEnabled}
                    />
                  )}
                </div>
              </div>
            )
          })()}
        </div>

        {/* Action messages — sent to the user via Mastodon when the scanner acts on their account */}
        <div className="pt-3 border-t border-gray-100">
          <button
            onClick={() => setActionMessagesOpen(o => !o)}
            className="text-xs font-medium text-gray-600 hover:text-gray-800 flex items-center gap-1"
          >
            <span>{actionMessagesOpen ? '▾' : '▸'}</span>
            <span>Action messages</span>
            <span className="font-normal text-gray-400">(shown to the user in Mastodon when their account is actioned)</span>
          </button>
          {actionMessagesOpen && (
            <div className="mt-2">
              <p className="text-xs text-gray-500 mb-2">
                Edit the text to customize. Supports
                {' '}<code className="px-1 py-0.5 rounded bg-gray-100 text-gray-700">{'{{username}}'}</code> — the local username.
              </p>
              <div className="space-y-3">
                {([
                  ['silence', 'Silence/limit', form.silenceActionMessage, form.setSilenceActionMessage, form.silenceEnabled, DEFAULT_ACTION_MESSAGES.silenced],
                  ['freeze', 'Freeze (disable)', form.freezeActionMessage, form.setFreezeActionMessage, form.freezeEnabled, DEFAULT_ACTION_MESSAGES.frozen],
                  ['suspend', 'Suspend', form.suspendActionMessage, form.setSuspendActionMessage, form.suspendEnabled, DEFAULT_ACTION_MESSAGES.suspended],
                ] as const).map(([key, label, value, setValue, enabled, defaultMsg]) => (
                  <div key={key}>
                    <div className="flex items-baseline justify-between mb-1">
                      <label className={`text-xs font-medium ${enabled ? 'text-gray-700' : 'text-gray-400'}`}>{label}</label>
                      <div className="flex items-center gap-2">
                        {value.trim() !== defaultMsg && value.trim() !== '' && (
                          <button
                            type="button"
                            onClick={() => setValue(defaultMsg)}
                            className="text-xs text-indigo-500 hover:text-indigo-700"
                          >
                            Reset to default
                          </button>
                        )}
                        <span className="text-xs text-gray-400">{value.length}/{ACTION_MESSAGE_MAX_LENGTH}</span>
                      </div>
                    </div>
                    <textarea
                      value={value}
                      onChange={(e) => setValue(e.target.value.slice(0, ACTION_MESSAGE_MAX_LENGTH))}
                      rows={2}
                      className="w-full text-sm px-3 py-2 border border-gray-200 rounded-lg focus:border-indigo-300 focus:ring-1 focus:ring-indigo-200 outline-none resize-y font-mono"
                    />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Timezone */}
        <div className="pt-3 border-t border-gray-100">
          <label className="block text-xs font-medium text-gray-600 mb-1">
            Instance timezone <span className="font-normal text-gray-400">(used to flag middle-of-night signups, 1am–6am)</span>
          </label>
          <div className="flex items-center gap-2">
            <TimezoneSelect value={form.timezone} onChange={form.setTimezone} />
            {form.timezone && (
              <button
                onClick={() => form.setTimezone('')}
                className="px-3 py-1.5 text-xs border border-gray-200 rounded-lg text-gray-500 hover:bg-gray-50"
              >
                Clear
              </button>
            )}
          </div>
        </div>

        {/* Scoring tests */}
        <ScoringTestsSection
          suspiciousTldsEnabled={form.suspiciousTldsEnabled} setSuspiciousTldsEnabled={form.setSuspiciousTldsEnabled}
          suspiciousTldsScore={form.suspiciousTldsScore} setSuspiciousTldsScore={form.setSuspiciousTldsScore}
          useCustomTlds={form.useCustomTlds} setUseCustomTlds={form.setUseCustomTlds}
          tldListText={form.tldListText} setTldListText={form.setTldListText}
          commonTldsEnabled={form.commonTldsEnabled} setCommonTldsEnabled={form.setCommonTldsEnabled}
          commonTldsScore={form.commonTldsScore} setCommonTldsScore={form.setCommonTldsScore}
          useCustomCommonTlds={form.useCustomCommonTlds} setUseCustomCommonTlds={form.setUseCustomCommonTlds}
          commonTldListText={form.commonTldListText} setCommonTldListText={form.setCommonTldListText}
          nightSignupEnabled={form.nightSignupEnabled} setNightSignupEnabled={form.setNightSignupEnabled}
          nightSignupScore={form.nightSignupScore} setNightSignupScore={form.setNightSignupScore}
          subdomainEnabled={form.subdomainEnabled} setSubdomainEnabled={form.setSubdomainEnabled}
          subdomainScore={form.subdomainScore} setSubdomainScore={form.setSubdomainScore}
          paymentDomainsEnabled={form.paymentDomainsEnabled} setPaymentDomainsEnabled={form.setPaymentDomainsEnabled}
          paymentDomainsScore={form.paymentDomainsScore} setPaymentDomainsScore={form.setPaymentDomainsScore}
          useCustomPaymentDomains={form.useCustomPaymentDomains} setUseCustomPaymentDomains={form.setUseCustomPaymentDomains}
          paymentDomainListText={form.paymentDomainListText} setPaymentDomainListText={form.setPaymentDomainListText}
          commercialDomainsEnabled={form.commercialDomainsEnabled} setCommercialDomainsEnabled={form.setCommercialDomainsEnabled}
          commercialDomainsScore={form.commercialDomainsScore} setCommercialDomainsScore={form.setCommercialDomainsScore}
          useCustomCommercialDomains={form.useCustomCommercialDomains} setUseCustomCommercialDomains={form.setUseCustomCommercialDomains}
          commercialDomainListText={form.commercialDomainListText} setCommercialDomainListText={form.setCommercialDomainListText}
          languageCheckEnabled={form.languageCheckEnabled} setLanguageCheckEnabled={form.setLanguageCheckEnabled}
          languageCheckScore={form.languageCheckScore} setLanguageCheckScore={form.setLanguageCheckScore}
          homoglyphMatchingEnabled={form.homoglyphMatchingEnabled} setHomoglyphMatchingEnabled={form.setHomoglyphMatchingEnabled}
          noAvatarEnabled={form.noAvatarEnabled} setNoAvatarEnabled={form.setNoAvatarEnabled}
          noAvatarScore={form.noAvatarScore} setNoAvatarScore={form.setNoAvatarScore}
          emptyBioEnabled={form.emptyBioEnabled} setEmptyBioEnabled={form.setEmptyBioEnabled}
          emptyBioScore={form.emptyBioScore} setEmptyBioScore={form.setEmptyBioScore}
          noHeaderEnabled={form.noHeaderEnabled} setNoHeaderEnabled={form.setNoHeaderEnabled}
          noHeaderScore={form.noHeaderScore} setNoHeaderScore={form.setNoHeaderScore}
          noPostsEnabled={form.noPostsEnabled} setNoPostsEnabled={form.setNoPostsEnabled}
          noPostsScore={form.noPostsScore} setNoPostsScore={form.setNoPostsScore}
          inviteChainEnabled={form.inviteChainEnabled} setInviteChainEnabled={form.setInviteChainEnabled}
          inviteChainScore={form.inviteChainScore} setInviteChainScore={form.setInviteChainScore}
          unconfirmedEmailEnabled={form.unconfirmedEmailEnabled} setUnconfirmedEmailEnabled={form.setUnconfirmedEmailEnabled}
          unconfirmedEmailBands={form.unconfirmedEmailBands} setUnconfirmedEmailBands={form.setUnconfirmedEmailBands}
          decorativeScriptEnabled={form.decorativeScriptEnabled} setDecorativeScriptEnabled={form.setDecorativeScriptEnabled}
          decorativeScriptBands={form.decorativeScriptBands} setDecorativeScriptBands={form.setDecorativeScriptBands}
          maxAccountAgeDays={form.maxAccountAgeDays}
          keywordLists={form.keywordLists} setKeywordLists={form.setKeywordLists}
          customKeywordGroups={form.customKeywordGroups} setCustomKeywordGroups={form.setCustomKeywordGroups}
          useCustomCommonProviders={form.useCustomCommonProviders} setUseCustomCommonProviders={form.setUseCustomCommonProviders}
          commonProviderListText={form.commonProviderListText} setCommonProviderListText={form.setCommonProviderListText}
          customDisposableListText={form.customDisposableListText} setCustomDisposableListText={form.setCustomDisposableListText}
          domainAgeEnabled={form.domainAgeEnabled} setDomainAgeEnabled={form.setDomainAgeEnabled}
          domainAgeBands={form.domainAgeBands} setDomainAgeBands={form.setDomainAgeBands}
          multipleIpsEnabled={form.multipleIpsEnabled} setMultipleIpsEnabled={form.setMultipleIpsEnabled}
          multipleIpsBands={form.multipleIpsBands} setMultipleIpsBands={form.setMultipleIpsBands}
          multipleCountriesEnabled={form.multipleCountriesEnabled} setMultipleCountriesEnabled={form.setMultipleCountriesEnabled}
          multipleCountriesBands={form.multipleCountriesBands} setMultipleCountriesBands={form.setMultipleCountriesBands}
          mxCustomProvidersEnabled={form.mxCustomProvidersEnabled} setMxCustomProvidersEnabled={form.setMxCustomProvidersEnabled}
          mxCustomProviderEntries={form.mxCustomProviderEntries} setMxCustomProviderEntries={form.setMxCustomProviderEntries}
          useCustomVpsHostKeywords={form.useCustomVpsHostKeywords} setUseCustomVpsHostKeywords={form.setUseCustomVpsHostKeywords}
          vpsHostKeywordListText={form.vpsHostKeywordListText} setVpsHostKeywordListText={form.setVpsHostKeywordListText}
          asnBlocklistText={form.asnBlocklistText} setAsnBlocklistText={form.setAsnBlocklistText}
          usernameSignals={form.usernameSignals} setUsernameSignals={form.setUsernameSignals}
          emailSignals={form.emailSignals} setEmailSignals={form.setEmailSignals}
          sfsRegion={form.sfsRegion} setSfsRegion={form.setSfsRegion}
          accountSignals={form.accountSignals} setAccountSignals={form.setAccountSignals}
          activitySignals={form.activitySignals} setActivitySignals={form.setActivitySignals}
          postSignals={form.postSignals} setPostSignals={form.setPostSignals}
          ipSignals={form.ipSignals} setIpSignals={form.setIpSignals}
          ipqsCount={ipqsSigs(form.ipVendor).length}
          customListsLocked={customListsLocked}
          filterText={filterText} setFilterText={setFilterText}
          extraSearch={extraSearch}
        />

        {/* Deployment-specific extra sections (e.g. SaaS cross-instance signals).
            Empty in the self-hosted build. */}
        <div id="scanner-extra-sections">{extraSections}</div>

        <SharedSignalsStatus />

        {/* IP reputation integration */}
        <IpqsConfigSection
          ipVendor={form.ipVendor} setIpVendor={form.setIpVendor}
          ipqsHasKey={ipqs.hasKey} ipqsMaskedKey={ipqs.maskedKey}
          ipqsEnabled={form.ipqsEnabled} setIpqsEnabled={form.setIpqsEnabled}
          ipqsKeyInput={ipqs.keyInput} setIpqsKeyInput={ipqs.setKeyInput}
          ipqsSaving={ipqs.saving} ipqsError={ipqs.error}
          saveIpqsKey={ipqs.saveKey} removeIpqsKey={ipqs.removeKey}
          abuseipdbHasKey={abuseipdb.hasKey} abuseipdbMaskedKey={abuseipdb.maskedKey}
          abuseipdbEnabled={form.abuseipdbEnabled} setAbuseipdbEnabled={form.setAbuseipdbEnabled}
          abuseipdbKeyInput={abuseipdb.keyInput} setAbuseipdbKeyInput={abuseipdb.setKeyInput}
          abuseipdbSaving={abuseipdb.saving} abuseipdbError={abuseipdb.error}
          saveAbuseipdbKey={abuseipdb.saveKey} removeAbuseipdbKey={abuseipdb.removeKey}
          ipqsEmail={form.ipqsEmail} setIpqsEmail={form.setIpqsEmail}
          ipqsIp={form.ipqsIp} setIpqsIp={form.setIpqsIp}
          filterText={filterText}
        />

        {/* Action row */}
        <ScannerActionRow
          instanceHost={instanceHost(instanceUrl)}
          scopeErrorBanner={scopeErrorBanner}
          config={config}
          saving={saving}
          isDirty={isDirty}
          extraSaveFailed={extraSaveFailed}
          onSave={saveSettings}
          running={running}
          runNowError={runNowError}
          setRunNowError={setRunNowError}
          onRunNow={runNow}
          dryRunUseUnsaved={dryRunUseUnsaved}
          unsavedTimezone={form.timezone || null}
          setDryRunUseUnsaved={setDryRunUseUnsaved}
          dryRunning={dryRunning}
          onRunDryRun={runDryRun}
          dryRunError={dryRunError}
          setDryRunError={setDryRunError}
          dryRunFilter={dryRunFilter}
          setDryRunFilter={setDryRunFilter}
          handlesInput={handlesInput}
          setHandlesInput={setHandlesInput}
          handlesRunning={handlesRunning}
          onRunHandlesDryRun={runHandlesDryRun}
          rateLimits={rateLimits}
        />
      </div>

      {/* Run result panel */}
      {lastResult !== null && (
        <div ref={resultPanelRef}>
          <ScanResultPanel
            lastResult={lastResult}
            instanceUrl={instanceUrl}
            onDismiss={() => setLastResult(null)}
          />
        </div>
      )}

      {/* Share bot scanner settings */}
      <div className="flex items-center gap-2 px-1">
        <button
          onClick={togglePublicProfile}
          disabled={saving}
          className={`relative inline-flex h-5 w-8 items-center rounded-full transition-colors disabled:opacity-50 shrink-0 ${
            config?.public_scanner_profile ? 'bg-indigo-400' : 'bg-gray-200'
          }`}
        >
          <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${config?.public_scanner_profile ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
        </button>
        <span className={`text-xs font-medium ${config?.public_scanner_profile ? 'text-indigo-600' : 'text-gray-400'}`}>
          Share bot scanner settings
        </span>
        {config?.public_scanner_profile && (
          <a
            href={`/scanner/${new URL(instanceUrl).hostname}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs text-gray-400 hover:text-indigo-600"
          >
            view →
          </a>
        )}
      </div>

      {form.showSuspendWarning && (
        <SuspendWarningModal
          onCancel={() => form.setShowSuspendWarning(false)}
          onConfirm={form.confirmEnableSuspend}
        />
      )}
      {unavailableAction && rejectUnavailable && (
        <RejectUnavailableModal
          action={unavailableAction}
          instanceUrl={instanceUrl} onClose={() => setUnavailableAction(null)}
        />
      )}
      {form.showApproveWarning && (
        <ApproveWarningModal
          onCancel={() => form.setShowApproveWarning(false)}
          onConfirm={form.confirmEnableApprove}
        />
      )}
      {form.showRejectWarning && (
        <RejectWarningModal
          onCancel={() => form.setShowRejectWarning(false)}
          onConfirm={form.confirmEnableReject}
        />
      )}
    </div>
  )
}
