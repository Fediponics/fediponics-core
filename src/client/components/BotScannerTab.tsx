import { useEffect, useState, useCallback, useRef } from 'react'
import { apiFetch, onRateLimitUpdate, elevationUrl } from '../lib/api.ts'
import { useIsFuture } from '../lib/useIsFuture.ts'
import { tokenHasAnyWriteScope } from '../../shared/scope.ts'
import type { ScannerConfig, WebhookInfo, ScanRunResult } from './scanner/types.ts'
import { EMPTY_DRY_RUN_FILTER, dryRunQuery, type DryRunFilterInput } from './scanner/dryRunFilter.ts'
import { instanceHost } from '../../shared/dry-run-filter.ts'
import { TimezoneSelect } from './scanner/TimezoneSelect.tsx'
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
import { ipqsSigs } from './scanner/scoring-signal-defs.ts'
import { SuspendWarningModal } from './scanner/SuspendWarningModal.tsx'
import { RejectWarningModal, ApproveWarningModal, RejectUnavailableModal } from './scanner/RejectWarningModal.tsx'
import { registrationModeOf, type RegistrationMode } from '../../shared/registration-mode.ts'
import { getScannerExtraSections, getScannerExtraSearch, getScannerEnableNotices, type ScannerExtraSection, type ScannerExtraSectionHandle, type ScannerExtraSectionProps } from '../lib/scannerExtraSections.tsx'
import SharedSignalsStatus from './scanner/SharedSignalsStatus.tsx'
import { ScannerStatusPill } from './scanner/ScannerStatusPill.tsx'
import { ScanAlertsPanel } from './scanner/ScanAlertsPanel.tsx'
import { RecentRunsPanel, recentRunsVisible } from './scanner/RecentRunsPanel.tsx'
import type { RecentScanRun } from '../../shared/scanner-run-history.ts'
import { QuickStartGuide } from './scanner/QuickStartGuide.tsx'
import { AutoScanCard } from './scanner/AutoScanCard.tsx'
import { ActionRulesSection } from './scanner/ActionRulesSection.tsx'
import { ActionMessagesSection } from './scanner/ActionMessagesSection.tsx'
import { PublicProfileToggle } from './scanner/PublicProfileToggle.tsx'
import { scannerSaveBlocker } from './scanner/saveBlocker.ts'
import { useSignalFocus } from './scanner/useSignalFocus.ts'
import type { ClientEntitlements } from '../auth-types.ts'

// Local, not shared from src/saas/shared/entitlements.ts (self-hosted has no SaaS module).
const DEFAULT_SCAN_INTERVAL_OPTIONS = [5, 10, 15, 20, 30, 60, 90, 120]

export default function BotScannerTab({ instanceUrl, appRole, currentUsername = null, entitlements }: { instanceUrl: string; appRole: 'owner' | 'admin' | 'user'; currentUsername?: string | null; entitlements?: ClientEntitlements }) {
  const scanIntervalFloor = entitlements?.scanIntervalFloorMinutes ?? 1
  const customListsLocked = entitlements?.customLists === false
  // Form state, and the saved config it was loaded from.
  const form = useScannerFormState()
  const { config, receiveConfig } = form
  // The instance's setting (under Settings), so read from the config: a form with edits isn't reloaded.
  const ephemeralTokenMode = config?.ephemeral_token_mode ?? false
  // Full choice set, including below-floor ones (IntervalSelect renders those
  // locked, not hidden). Always includes the floor and current value too, in
  // case either isn't a fixed option.
  const intervalOptions = Array.from(new Set([
    scanIntervalFloor,
    ...DEFAULT_SCAN_INTERVAL_OPTIONS,
    ...(config ? [config.interval_minutes] : []),
  ])).sort((a, b) => a - b)
  const loadingConfig = config === null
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

  const [filterText, setFilterText] = useSignalFocus(!loadingConfig)

  useEffect(() => onRateLimitUpdate(setRateLimits), [])
  // Re-renders once when the pause ends, so the paused banner clears; the
  // countdowns tick themselves (TimeRemaining).
  const isRateLimited = useIsFuture(config?.rate_limited_until ? Date.parse(config.rate_limited_until) : null)
  const [unavailableAction, setUnavailableAction] = useState<'reject' | 'approve' | null>(null)
  // Recent runs: null = automatic (shown only after a failed run); the status pill sets it.
  const [runsOverride, setRunsOverride] = useState<boolean | null>(null)
  // `pnpm dev` only: ?preview=runs|runs-ok|runs-empty shows example runs (see recent-runs-preview.ts).
  const [previewRuns, setPreviewRuns] = useState<RecentScanRun[] | null>(null)
  useEffect(() => {
    const preview = import.meta.env.DEV ? new URLSearchParams(window.location.search).get('preview') : null
    if (!preview?.startsWith('runs')) return
    let cancelled = false
    import('./scanner/recent-runs-preview.ts').then(({ RECENT_RUNS_PREVIEWS }) => {
      if (!cancelled) setPreviewRuns(RECENT_RUNS_PREVIEWS[preview] ?? RECENT_RUNS_PREVIEWS.runs)
    })
    return () => { cancelled = true }
  }, [])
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

    // This connection's view of the scanner's chosen account, merged like the config.
    let seenConfig = false
    let scannerTokenId: string | null | undefined
    const es = new EventSource('/api/scanner/stream')
    es.onmessage = (e: MessageEvent<string>) => {
      let data: Partial<ScannerConfig>
      try {
        const parsed = JSON.parse(e.data) as { _type?: string } & Partial<ScannerConfig>
        if (parsed._type && parsed._type !== 'scanner_state') return
        data = parsed
      } catch (err) {
        console.warn('BotScanner SSE: malformed event payload', err)
        return
      }
      // Before a full config, a partial update has nothing to apply to (the reducer drops it too).
      if (!seenConfig && !data.misc_signals) return
      // Switching the scanner on or running a scan can choose its account.
      if (seenConfig && data.scanner_token_id !== undefined && data.scanner_token_id !== scannerTokenId) {
        fetchTokenInfo()
      }
      if (data.scanner_token_id !== undefined) scannerTokenId = data.scanner_token_id
      seenConfig = true
      receiveConfig(data)
    }
    return () => es.close()
  }, [fetchIpqsState, fetchAbuseipdbState, fetchWebhookInfo, fetchTokenInfo, receiveConfig])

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
    const blocker = scannerSaveBlocker(form)
    if (blocker) { alert(blocker); return }
    setSaving(true)
    setExtraSaveFailed(false)
    try {
      const sent = form.buildPayload()
      const before = form.config
      // silent: this route renders its own inline scope-error banner with a
      // "Grant write access" link — suppress apiFetch's confirm dialog so the
      // user doesn't see both a modal AND the inline banner at once.
      const res = await apiFetch('/api/scanner/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sent),
        silent: true,
      }).catch((err: unknown) => {
        // fetch rejects with a TypeError when the request can't be sent; anything else is a bug.
        if (err instanceof TypeError) return null
        throw err
      })
      setSaveUnreachable(!res)
      if (res?.ok) {
        form.setScopeError(null)
        const body = await res.json().catch(() => null) as { config?: Partial<ScannerConfig> } | null
        form.saveSucceeded(sent, body?.config, before)
      } else if (res && (res.status === 400 || res.status === 403)) {
        const body = await res.json().catch(() => ({}))
        if (body?.code === 'missing_admin_write_scope') {
          form.setScopeError(body.detail ?? body.error)
        }
      }
      // Persist any registered extra sections (e.g. SaaS cross-instance
      // signals) too — independent endpoints, independent of /config above.
      // Surface a failure so the shared button doesn't silently succeed.
      const extraResults = await Promise.all([...extraHandlesRef.current.values()].map((h) => h.save().catch(() => false)))
      setExtraSaveFailed(extraResults.some((ok) => !ok))
    } finally {
      setSaving(false)
    }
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
  const [extraDirty, setExtraDirty] = useState(false)
  const [extraSaveFailed, setExtraSaveFailed] = useState(false)
  const [saveUnreachable, setSaveUnreachable] = useState(false)
  const onExtraHandle = useCallback((Section: ScannerExtraSection, handle: ScannerExtraSectionHandle | null) => {
    if (handle) extraHandlesRef.current.set(Section, handle)
    else extraHandlesRef.current.delete(Section)
    setExtraDirty([...extraHandlesRef.current.values()].some((h) => h.isDirty))
  }, [setExtraDirty])

  const isDirty = form.isDirty || extraDirty

  // A clean form has nothing left from a failed save to warn about.
  useEffect(() => {
    if (!isDirty) {
      setDryRunUseUnsaved(false)
      setSaveUnreachable(false)
    }
  }, [isDirty])

  if (loadingConfig) return <div className="text-center py-12 text-gray-400">Loading...</div>

  const isActivelyScanning = config?.is_scanning || running || dryRunning || config?.is_dry_running
  const recentRuns = previewRuns ?? config?.recent_runs ?? []
  const showRecentRuns = recentRunsVisible(recentRuns, runsOverride)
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

  const extraSections = getScannerExtraSections().map((Section, i) => (
    <ExtraSectionSlot key={i} Section={Section} onHandle={onExtraHandle} instanceUrl={instanceUrl} appRole={appRole} filterText={filterText} />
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
        <ScannerStatusPill
          scanning={!!isActivelyScanning}
          enabled={!!config?.enabled}
          pressed={showRecentRuns}
          onClick={() => setRunsOverride(!showRecentRuns)}
        />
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
      <ScanAlertsPanel config={config} isRateLimited={isRateLimited} onClear={clearAlerts} />
      {/* Opened by the pill: start expanded. Shown on its own after a failure: start collapsed. */}
      {showRecentRuns && <RecentRunsPanel runs={recentRuns} defaultOpen={runsOverride === true} />}

      {guideOpen && (
        <QuickStartGuide
          onDismiss={() => { setGuideOpen(false); try { localStorage.setItem('botScanner.guideSeen', '1') } catch { /* ignore */ } }}
        />
      )}

      {/* Orphan token banner — lifted out of TokenStorageSection so it's
          always visible when ephemeral mode is on + stale tokens exist,
          regardless of whether the storage panel inside Trigger mode is
          open. Renders null when count is 0. */}
      <OrphanTokenBanner count={config?.orphan_token_count ?? 0} onClear={clearOrphanTokens} />

      <AutoScanCard
        enabled={config.enabled}
        lastRunAt={config.last_run_at}
        saving={saving}
        ephemeralTokenMode={ephemeralTokenMode}
        webhookOnly={!!webhookInfo?.webhook_active && !form.intervalEnabled}
        onToggle={toggleEnabled}
        notices={getScannerEnableNotices()}
        onShowChecks={(query) => {
          setFilterText(query)
          document.getElementById('scanner-extra-sections')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
        }}
      />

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
            ephemeralTokenMode={ephemeralTokenMode}
          />
        )}

        {/* Trigger mode, with the instance's token storage (set under Settings).
            When ephemeral is on, swaps interval/webhook toggles for API docs. */}
        <TriggerModeSection
          intervalEnabled={form.intervalEnabled} setIntervalEnabled={form.setIntervalEnabled}
          intervalMin={form.intervalMin} setIntervalMin={form.setIntervalMin}
          intervalOptions={intervalOptions}
          intervalFloorMinutes={scanIntervalFloor}
          maxAccountAgeDays={form.maxAccountAgeDays} setMaxAccountAgeDays={form.setMaxAccountAgeDays}
          webhookActive={webhookInfo?.webhook_active ?? false}
          webhookScanningLocked={entitlements?.webhookScanning === false}
          ephemeralTokenMode={ephemeralTokenMode}
        />

        <div className="flex gap-4 pt-1 border-t border-gray-100" />

        {/* Threshold toggles + slider */}
        <div className="pt-3 border-t border-gray-100">
          <ActionRulesSection form={form} rejectUnavailable={rejectUnavailable} onUnavailable={setUnavailableAction} />
        </div>

        {/* Action messages — sent to the user via Mastodon when the scanner acts on their account */}
        <ActionMessagesSection form={form} />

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
          saveUnreachable={saveUnreachable}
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

      <PublicProfileToggle
        on={!!config.public_scanner_profile}
        saving={saving}
        instanceUrl={instanceUrl}
        onToggle={togglePublicProfile}
      />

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

// Gives a deployment's extra section a stable `register` (see ScannerExtraSectionProps),
// so its save handle joins the shared Save button.
function ExtraSectionSlot({ Section, onHandle, ...props }: Omit<ScannerExtraSectionProps, 'register'> & {
  Section: ScannerExtraSection
  onHandle: (Section: ScannerExtraSection, handle: ScannerExtraSectionHandle | null) => void
}) {
  const register = useCallback((handle: ScannerExtraSectionHandle | null) => onHandle(Section, handle), [onHandle, Section])
  return <Section {...props} register={register} />
}
