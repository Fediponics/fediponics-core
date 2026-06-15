import { useEffect, useState, useCallback, useRef } from 'react'
import { apiFetch, onRateLimitUpdate, elevationUrl } from '../lib/api.ts'
import { tokenHasAnyWriteScope } from '../../shared/scope.ts'
import type { ScannerConfig, WebhookInfo, ScanRunResult } from './scanner/types.ts'
import { TimezoneSelect } from './scanner/TimezoneSelect.tsx'
import { ThresholdSlider } from './scanner/ThresholdSlider.tsx'
import { ScanResultPanel } from './scanner/ScanResultPanel.tsx'
import { ScoringTestsSection } from './scanner/ScoringTestsSection.tsx'
import { TestSuitePanel } from './scanner/TestSuitePanel.tsx'
import { ScannerKeySection } from './scanner/ScannerKeySection.tsx'
import type { ScannerKeyTokenInfo } from './scanner/ScannerKeySection.tsx'
import { TriggerModeSection } from './scanner/TriggerModeSection.tsx'
import { OrphanTokenBanner } from './scanner/OrphanTokenBanner.tsx'
import { IpqsConfigSection } from './scanner/IpqsConfigSection.tsx'
import { WelcomePostSection } from './scanner/WelcomePostSection.tsx'
import { useScannerFormState } from './scanner/useScannerFormState.ts'
import { DEFAULT_ACTION_MESSAGES, ACTION_MESSAGE_MAX_LENGTH } from '../../shared/scanner-defaults.ts'

function formatTimeRemaining(until: Date, now: number): string {
  const diff = Math.max(0, Math.floor((until.getTime() - now) / 1000))
  if (diff === 0) return 'shortly'
  if (diff < 60) return `in ${diff}s`
  return `in ${Math.floor(diff / 60)}m ${diff % 60}s`
}

export default function BotScannerTab({ instanceUrl, appRole }: { instanceUrl: string; appRole: 'owner' | 'admin' | 'user' }) {
  const [config, setConfig] = useState<ScannerConfig | null>(null)
  const [loadingConfig, setLoadingConfig] = useState(true)
  const [saving, setSaving] = useState(false)
  const [running, setRunning] = useState(false)
  const [runNowError, setRunNowError] = useState<string | null>(null)
  const [dryRunning, setDryRunning] = useState(false)
  const [dryRunUseUnsaved, setDryRunUseUnsaved] = useState(false)
  const [dryRunError, setDryRunError] = useState<string | null>(null)
  const [handlesInput, setHandlesInput] = useState('')
  const [handlesRunning, setHandlesRunning] = useState(false)
  const [lastResult, setLastResult] = useState<ScanRunResult | null>(null)
  const resultPanelRef = useRef<HTMLDivElement>(null)
  const [rateLimits, setRateLimits] = useState<{ limit: number; remaining: number; reset: string } | null>(null)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (lastResult !== null) {
      resultPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }, [lastResult])

  useEffect(() => onRateLimitUpdate(setRateLimits), [])
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const [actionMessagesOpen, setActionMessagesOpen] = useState(false)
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

  const setPreferredToken = async (tokenId: number | null) => {
    setTokenSaving(true)
    const res = await apiFetch('/api/scanner/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token_id: tokenId }),
    })
    if (res.ok) setTokenInfo(await res.json())
    setTokenSaving(false)
  }

  // Webhook state
  const [webhookInfo, setWebhookInfo] = useState<WebhookInfo | null>(null)
  const [webhookWorking, setWebhookWorking] = useState(false)
  const [webhookSecretInput, setWebhookSecretInput] = useState('')

  const fetchWebhookInfo = useCallback(async () => {
    const res = await apiFetch('/api/scanner/webhook')
    if (res.ok) setWebhookInfo(await res.json() as WebhookInfo)
  }, [])

  const saveWebhookSecret = async () => {
    setWebhookWorking(true)
    const res = await apiFetch('/api/scanner/webhook/secret', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: webhookSecretInput.trim() }),
    })
    if (res.ok) { setWebhookSecretInput(''); await fetchWebhookInfo() }
    else { const d = await res.json() as { error?: string }; alert(d.error ?? 'Failed to save secret') }
    setWebhookWorking(false)
  }

  const disableWebhook = async () => {
    setWebhookWorking(true)
    const res = await apiFetch('/api/scanner/webhook/disable', { method: 'POST' })
    if (res.ok) { await fetchWebhookInfo() }
    setWebhookWorking(false)
  }

  // IPQS API key state. Vendor selection and the per-vendor "enabled" toggle
  // are staged through useScannerFormState + main /config save — only the
  // secret key itself goes through this dedicated endpoint.
  const [ipqsHasKey, setIpqsHasKey] = useState(false)
  const [ipqsMaskedKey, setIpqsMaskedKey] = useState<string | null>(null)
  const [ipqsKeyInput, setIpqsKeyInput] = useState('')
  const [ipqsSaving, setIpqsSaving] = useState(false)

  const syncIpqs = (data: { has_key: boolean; masked_key: string | null }) => {
    setIpqsHasKey(data.has_key)
    setIpqsMaskedKey(data.masked_key)
  }

  const fetchIpqsKey = useCallback(async () => {
    const res = await apiFetch('/api/scanner/ipqs-key')
    if (res.ok) syncIpqs(await res.json() as { has_key: boolean; masked_key: string | null })
  }, [])

  const saveIpqsKey = async () => {
    setIpqsSaving(true)
    const res = await apiFetch('/api/scanner/ipqs-key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: ipqsKeyInput.trim() || null }),
    })
    if (res.ok) { syncIpqs(await res.json() as { has_key: boolean; masked_key: string | null }); setIpqsKeyInput('') }
    setIpqsSaving(false)
  }

  const removeIpqsKey = async () => {
    setIpqsSaving(true)
    const res = await apiFetch('/api/scanner/ipqs-key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: null }),
    })
    if (res.ok) { setIpqsHasKey(false); setIpqsMaskedKey(null) }
    setIpqsSaving(false)
  }

  // AbuseIPDB API key state — see IPQS comment above.
  const [abuseipdbHasKey, setAbuseipdbHasKey] = useState(false)
  const [abuseipdbMaskedKey, setAbuseipdbMaskedKey] = useState<string | null>(null)
  const [abuseipdbKeyInput, setAbuseipdbKeyInput] = useState('')
  const [abuseipdbSaving, setAbuseipdbSaving] = useState(false)

  const syncAbuseipdb = (data: { has_key: boolean; masked_key: string | null }) => {
    setAbuseipdbHasKey(data.has_key)
    setAbuseipdbMaskedKey(data.masked_key)
  }

  const fetchAbuseipdbKey = useCallback(async () => {
    const res = await apiFetch('/api/scanner/abuseipdb-key')
    if (res.ok) syncAbuseipdb(await res.json() as { has_key: boolean; masked_key: string | null })
  }, [])

  const saveAbuseipdbKey = async () => {
    setAbuseipdbSaving(true)
    const res = await apiFetch('/api/scanner/abuseipdb-key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: abuseipdbKeyInput.trim() || null }),
    })
    if (res.ok) { syncAbuseipdb(await res.json() as { has_key: boolean; masked_key: string | null }); setAbuseipdbKeyInput('') }
    setAbuseipdbSaving(false)
  }

  const removeAbuseipdbKey = async () => {
    setAbuseipdbSaving(true)
    const res = await apiFetch('/api/scanner/abuseipdb-key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: null }),
    })
    if (res.ok) syncAbuseipdb(await res.json() as { has_key: boolean; masked_key: string | null })
    setAbuseipdbSaving(false)
  }

  // Form state
  const form = useScannerFormState()
  const syncFormRef = useRef(true)
  const configRef = useRef<ScannerConfig | null>(null)
  const formRef = useRef(form)
  useEffect(() => { formRef.current = form })

  useEffect(() => {
    fetchIpqsKey()
    fetchAbuseipdbKey()
    fetchWebhookInfo()
    fetchTokenInfo()

    const es = new EventSource('/api/scanner/stream')
    es.onmessage = (e: MessageEvent<string>) => {
      let data: ScannerConfig
      try {
        data = JSON.parse(e.data) as ScannerConfig
      } catch (err) {
        console.warn('BotScanner SSE: malformed event payload', err)
        return
      }
      const prevConfig = configRef.current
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
  }, [fetchIpqsKey, fetchAbuseipdbKey, fetchWebhookInfo, fetchTokenInfo])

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
    setSaving(true)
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
      form.setWelcomePostScopeError(null)
    } else {
      syncFormRef.current = false
      if (res.status === 400 || res.status === 403) {
        const body = await res.json().catch(() => ({}))
        if (body?.code === 'missing_write_statuses_scope' || body?.code === 'missing_admin_write_scope') {
          form.setWelcomePostScopeError(body.detail ?? body.error)
        }
      }
    }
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
    const res = dryRunUseUnsaved
      ? await apiFetch('/api/scanner/preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(form.buildPayload()),
        })
      : await apiFetch('/api/scanner/run?dry_run=true', { method: 'POST' })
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

  const isDirty = form.computeIsDirty(config)

  useEffect(() => {
    if (!isDirty) setDryRunUseUnsaved(false)
  }, [isDirty])

  if (loadingConfig) return <div className="text-center py-12 text-gray-400">Loading...</div>

  const isActivelyScanning = config?.is_scanning || running || dryRunning || config?.is_dry_running
  const rateLimitedUntil = config?.rate_limited_until ? new Date(config.rate_limited_until) : null
  const isRateLimited = !!rateLimitedUntil && rateLimitedUntil.getTime() > now

  // Warn when the scanner's *selected* token can't perform the writes the
  // scanner needs. Distinct from the session's scope (sidebar badge): the
  // scanner uses whichever token getLatestTokenForInstance returns, which
  // may belong to a different user than the one currently logged in.
  const currentScannerToken = tokenInfo?.current_token_id != null
    ? tokenInfo.available.find(t => t.id === tokenInfo.current_token_id) ?? null
    : null
  const scannerHasWrite = currentScannerToken ? tokenHasAnyWriteScope(currentScannerToken.scope) : null
  const writeCapableAvailable = (tokenInfo?.available ?? []).some(t => tokenHasAnyWriteScope(t.scope))

  const scopeErrorBanner = form.welcomePostScopeError ? (
    <div className="px-3 py-2.5 bg-red-50 border border-red-300 rounded-lg flex items-start gap-2">
      <span className="text-red-500 text-base leading-none mt-0.5 flex-shrink-0">⚠</span>
      <div className="flex-1">
        <p className="text-xs font-medium text-red-700">{form.welcomePostScopeError}</p>
        <a
          href={elevationUrl()}
          className="text-xs font-semibold text-red-800 underline hover:text-red-900 mt-1 inline-block"
        >
          Grant write access →
        </a>
      </div>
    </div>
  ) : null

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

      {/* Global scanner disabled notice */}
      {scannerNotice?.disabled && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 overflow-hidden">
          <div className="px-4 py-3">
            <p className="text-sm font-semibold text-amber-800">Bot scanning is currently disabled</p>
            {scannerNotice.message && (
              <p className="text-xs text-amber-700 mt-1">{scannerNotice.message}</p>
            )}
          </div>
        </div>
      )}

      {/* Scanner token is read-only — automations can't run */}
      {scannerHasWrite === false && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 overflow-hidden">
          <div className="px-4 py-3">
            <p className="text-sm font-semibold text-amber-800">
              {config?.enabled ? 'Scanner is using' : 'Scanner is set to use'} a read-only token
              {tokenInfo?.username ? ` (@${tokenInfo.username})` : ''}
            </p>
            <p className="text-xs text-amber-700 mt-1">
              {config?.enabled
                ? 'Scoring still runs, but welcome posts and auto-actions (silence, freeze, suspend) cannot be performed until the scanner has a token with write access.'
                : 'If you turn the scanner on, scoring will run but welcome posts and auto-actions (silence, freeze, suspend) will be skipped until the scanner has a token with write access.'}
            </p>
            {writeCapableAvailable ? (
              <p className="text-xs text-amber-700 mt-1">
                A write-capable token is connected to this instance — pin it in <span className="font-medium">API key settings</span> below to enable automations.
              </p>
            ) : (
              <a
                href={elevationUrl()}
                className="inline-block mt-1.5 text-xs font-semibold text-amber-900 underline hover:text-amber-950"
              >
                Grant write access →
              </a>
            )}
          </div>
        </div>
      )}

      {/* Rate limit paused notice */}
      {isRateLimited && rateLimitedUntil && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3">
            <div>
              <span className="text-sm font-semibold text-amber-800">Scanner paused — rate limit</span>
              <span className="text-xs text-amber-600 ml-2">Resumes {formatTimeRemaining(rateLimitedUntil, now)}</span>
            </div>
            <button onClick={clearAlerts} className="text-xs text-amber-400 hover:text-amber-700">✕ Dismiss</button>
          </div>
        </div>
      )}

      {/* Scan alerts — real errors and service warnings */}
      {((config?.last_run_error && !isRateLimited) || (config?.last_run_service_errors && config.last_run_service_errors.length > 0)) && (
        <div className="rounded-xl border border-gray-200 overflow-hidden">
          <div className="flex items-center justify-between px-4 py-2 bg-gray-50 border-b border-gray-200">
            <span className="text-xs text-gray-500">
              {config?.last_run_at ? `From scan on ${new Date(config.last_run_at).toLocaleString()}` : 'From last scan'}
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
                <span className="flex-shrink-0 w-5 h-5 rounded-full bg-indigo-200 text-indigo-700 text-xs font-bold flex items-center justify-center mt-0.5">{i + 1}</span>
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

      {/* Enable toggle card */}
      <div className={`bg-white border rounded-xl p-5 transition-colors ${config?.enabled ? 'border-green-200' : 'border-gray-200'}`}>
        <div className="flex items-center gap-3">
          <button
            onClick={toggleEnabled}
            disabled={saving || form.ephemeralTokenMode}
            title={form.ephemeralTokenMode ? 'Disabled in ephemeral mode — see below' : undefined}
            className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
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
                  ? ` Last run: ${new Date(config.last_run_at).toLocaleString()}`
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
          instanceUrl={instanceUrl}
          intervalEnabled={form.intervalEnabled} setIntervalEnabled={form.setIntervalEnabled}
          intervalMin={form.intervalMin} setIntervalMin={form.setIntervalMin}
          maxAccountAgeDays={form.maxAccountAgeDays} setMaxAccountAgeDays={form.setMaxAccountAgeDays}
          webhookInfo={webhookInfo}
          webhookWorking={webhookWorking}
          webhookSecretInput={webhookSecretInput} setWebhookSecretInput={setWebhookSecretInput}
          disableWebhook={disableWebhook}
          saveWebhookSecret={saveWebhookSecret}
          ephemeralTokenMode={form.ephemeralTokenMode}
          setEphemeralTokenMode={(v: boolean) => {
            form.setEphemeralTokenMode(v)
            if (v) form.setIntervalEnabled(false)
          }}
          welcomePostEnabled={form.welcomePostEnabled}
        />

        <div className="flex gap-4 pt-1 border-t border-gray-100" />

        {/* Threshold toggles + slider */}
        <div className="pt-3 border-t border-gray-100">
          <div className="flex items-center gap-4 flex-wrap mb-1">
            <div className="flex items-center gap-2">
              <button
                onClick={form.toggleSilence}
                className={`relative inline-flex h-5 w-8 items-center rounded-full transition-colors flex-shrink-0 ${form.silenceEnabled ? 'bg-orange-400' : 'bg-gray-200'}`}
              >
                <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${form.silenceEnabled ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
              </button>
              <label className={`text-xs font-medium ${form.silenceEnabled ? 'text-orange-600' : 'text-gray-400'}`}>Silence/limit</label>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={form.toggleFreeze}
                className={`relative inline-flex h-5 w-8 items-center rounded-full transition-colors flex-shrink-0 ${form.freezeEnabled ? 'bg-yellow-400' : 'bg-gray-200'}`}
              >
                <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${form.freezeEnabled ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
              </button>
              <label className={`text-xs font-medium ${form.freezeEnabled ? 'text-yellow-600' : 'text-gray-400'}`}>Freeze</label>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={form.toggleSuspend}
                className={`relative inline-flex h-5 w-8 items-center rounded-full transition-colors flex-shrink-0 ${form.suspendEnabled ? 'bg-red-400' : 'bg-gray-200'}`}
              >
                <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${form.suspendEnabled ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
              </button>
              <label className={`text-xs font-medium ${form.suspendEnabled ? 'text-red-600' : 'text-gray-400'}`}>Suspend</label>
            </div>
          </div>
          <ThresholdSlider
            silenceThreshold={form.silenceThreshold} setSilenceThreshold={form.setSilenceThreshold} silenceEnabled={form.silenceEnabled}
            freezeThreshold={form.freezeThreshold} setFreezeThreshold={form.setFreezeThreshold} freezeEnabled={form.freezeEnabled}
            suspendThreshold={form.suspendThreshold} setSuspendThreshold={form.setSuspendThreshold} suspendEnabled={form.suspendEnabled}
          />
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
          keywordLists={form.keywordLists} setKeywordLists={form.setKeywordLists}
          customKeywordGroups={form.customKeywordGroups} setCustomKeywordGroups={form.setCustomKeywordGroups}
          useCustomCommonProviders={form.useCustomCommonProviders} setUseCustomCommonProviders={form.setUseCustomCommonProviders}
          commonProviderListText={form.commonProviderListText} setCommonProviderListText={form.setCommonProviderListText}
          usernameSignals={form.usernameSignals} setUsernameSignals={form.setUsernameSignals}
          emailSignals={form.emailSignals} setEmailSignals={form.setEmailSignals}
          accountSignals={form.accountSignals} setAccountSignals={form.setAccountSignals}
          activitySignals={form.activitySignals} setActivitySignals={form.setActivitySignals}
          postSignals={form.postSignals} setPostSignals={form.setPostSignals}
          ipSignals={form.ipSignals} setIpSignals={form.setIpSignals}
          ipqsCount={form.ipVendor === 'abuseipdb' ? 3 : 11}
        />

        {/* IP reputation integration */}
        <IpqsConfigSection
          ipVendor={form.ipVendor} setIpVendor={form.setIpVendor}
          ipqsHasKey={ipqsHasKey} ipqsMaskedKey={ipqsMaskedKey}
          ipqsEnabled={form.ipqsEnabled} setIpqsEnabled={form.setIpqsEnabled}
          ipqsKeyInput={ipqsKeyInput} setIpqsKeyInput={setIpqsKeyInput}
          ipqsSaving={ipqsSaving}
          saveIpqsKey={saveIpqsKey} removeIpqsKey={removeIpqsKey}
          abuseipdbHasKey={abuseipdbHasKey} abuseipdbMaskedKey={abuseipdbMaskedKey}
          abuseipdbEnabled={form.abuseipdbEnabled} setAbuseipdbEnabled={form.setAbuseipdbEnabled}
          abuseipdbKeyInput={abuseipdbKeyInput} setAbuseipdbKeyInput={setAbuseipdbKeyInput}
          abuseipdbSaving={abuseipdbSaving}
          saveAbuseipdbKey={saveAbuseipdbKey} removeAbuseipdbKey={removeAbuseipdbKey}
          ipqsEmail={form.ipqsEmail} setIpqsEmail={form.setIpqsEmail}
          ipqsIp={form.ipqsIp} setIpqsIp={form.setIpqsIp}
        />

        {/* Welcome post */}
        <WelcomePostSection
          welcomePostEnabled={form.welcomePostEnabled}
          setWelcomePostEnabled={(v) => {
            form.setWelcomePostEnabled(v)
            if (!v) form.setWelcomePostScopeError(null)
          }}
          welcomePostTemplate={form.welcomePostTemplate} setWelcomePostTemplate={form.setWelcomePostTemplate}
          welcomePostVisibility={form.welcomePostVisibility} setWelcomePostVisibility={form.setWelcomePostVisibility}
          welcomePostMinSeconds={form.welcomePostMinSeconds} setWelcomePostMinSeconds={form.setWelcomePostMinSeconds}
          welcomePostTooFastReplyEnabled={form.welcomePostTooFastReplyEnabled} setWelcomePostTooFastReplyEnabled={form.setWelcomePostTooFastReplyEnabled}
          welcomePostTooFastReplyScore={form.welcomePostTooFastReplyScore} setWelcomePostTooFastReplyScore={form.setWelcomePostTooFastReplyScore}
          welcomePostTooFastFavEnabled={form.welcomePostTooFastFavEnabled} setWelcomePostTooFastFavEnabled={form.setWelcomePostTooFastFavEnabled}
          welcomePostTooFastFavScore={form.welcomePostTooFastFavScore} setWelcomePostTooFastFavScore={form.setWelcomePostTooFastFavScore}
          welcomePostTooFastBoostEnabled={form.welcomePostTooFastBoostEnabled} setWelcomePostTooFastBoostEnabled={form.setWelcomePostTooFastBoostEnabled}
          welcomePostTooFastBoostScore={form.welcomePostTooFastBoostScore} setWelcomePostTooFastBoostScore={form.setWelcomePostTooFastBoostScore}
          scopeError={form.welcomePostScopeError}
        />

        {/* Action row */}
        <div className="flex flex-col gap-2 pt-3 border-t border-gray-100">
          {scopeErrorBanner}
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={saveSettings}
              disabled={saving || !isDirty}
              className="px-4 py-1.5 bg-indigo-600 text-white text-sm rounded-lg hover:bg-indigo-700 disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save settings'}
            </button>
            {!isDirty && !saving && (
              <span className="text-xs text-gray-400">Nothing to save - no changes made</span>
            )}
          </div>
          {config?.last_run_at && (
            <span className="text-xs text-gray-400">
              Last scan: {config.last_run_checked ?? config.last_run_accounts_checked} checked
              {config.last_run_actioned != null ? `, ${config.last_run_actioned} actioned` : ''}
              {(config.last_run_ipqs_api_calls ?? 0) > 0 || (config.last_run_ipqs_cache_hits ?? 0) > 0
                ? ` · ${config.ip_reputation_vendor === 'abuseipdb' ? 'AbuseIPDB' : 'IPQS'} ${config.last_run_ipqs_api_calls} API / ${config.last_run_ipqs_cache_hits} cached`
                : ''}
            </span>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={runNow}
              disabled={running || config?.is_scanning || isDirty}
              className="px-4 py-1.5 bg-white border border-gray-200 text-sm rounded-lg hover:bg-gray-50 disabled:opacity-50"
            >
              {running || config?.is_scanning ? '⏳ Scanning…' : '▶ Run now'}
            </button>
            <span className="text-xs text-gray-500">
              {isDirty
                ? 'Save your settings first — run now uses saved settings, not unsaved changes.'
                : 'Runs the scanner and applies actions to real account data.'}
            </span>
          </div>
          {runNowError && (
            <div className="flex items-start justify-between gap-3 bg-red-50 border border-red-200 text-red-700 text-sm px-3 py-2 rounded-lg">
              <span><span className="font-semibold">Scan failed:</span> {runNowError}</span>
              <button onClick={() => setRunNowError(null)} className="text-xs text-red-400 hover:text-red-700 flex-shrink-0">✕</button>
            </div>
          )}
          <div className="flex flex-col gap-2 pt-2 border-t border-gray-100">
            <div className="flex items-center gap-3">
              <label className="text-xs text-gray-600 font-medium">Dry run</label>
              <div className="flex rounded border border-gray-200 overflow-hidden text-xs">
                <button
                  onClick={() => setDryRunUseUnsaved(false)}
                  className={`px-2.5 py-1 ${!dryRunUseUnsaved ? 'bg-gray-100 font-medium text-gray-800' : 'text-gray-500 hover:bg-gray-50'}`}
                >
                  Saved
                </button>
                {/* disabled:pointer-events-none lets the wrapper span receive
                    the hover so its title tooltip fires while the button is disabled. */}
                <span
                  title={!isDirty ? 'No unsaved changes — edit settings above to enable' : undefined}
                  className={!isDirty ? 'inline-block cursor-not-allowed' : 'inline-block'}
                >
                  <button
                    onClick={() => setDryRunUseUnsaved(true)}
                    disabled={!isDirty}
                    className={`px-2.5 py-1 border-l border-gray-200 disabled:opacity-40 disabled:pointer-events-none ${dryRunUseUnsaved ? 'bg-gray-100 font-medium text-gray-800' : 'text-gray-500 hover:bg-gray-50'}`}
                  >
                    Unsaved changes
                  </button>
                </span>
              </div>
            </div>
            <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2">
              <button
                onClick={runDryRun}
                disabled={dryRunning || config?.is_dry_running || config?.is_scanning}
                className="px-4 py-1.5 bg-amber-50 border border-amber-200 text-amber-700 text-sm rounded-lg hover:bg-amber-100 disabled:opacity-50 whitespace-nowrap"
              >
                {dryRunning ? '⏳ Running…' : '🧪 Dry run all'}
              </button>
              <span className="text-xs text-gray-500">
                {dryRunUseUnsaved
                  ? 'Previews using your current unsaved changes — no changes will be made.'
                  : isDirty
                    ? 'Previews using saved settings — unsaved edits above are ignored. Toggle to "Unsaved changes" to include them.'
                    : 'Previews what the scanner would do against recent accounts — no changes will be made.'}
              </span>
              <button
                onClick={runHandlesDryRun}
                disabled={handlesRunning || handlesInput.trim().length === 0}
                className="px-4 py-1.5 bg-amber-50 border border-amber-200 text-amber-700 text-sm rounded-lg hover:bg-amber-100 disabled:opacity-50 whitespace-nowrap self-start"
              >
                {handlesRunning ? '⏳ Running…' : '🧪 Dry run handles'}
              </button>
              <div className="flex flex-col gap-1">
                <textarea
                  value={handlesInput}
                  onChange={(e) => setHandlesInput(e.target.value)}
                  placeholder="alice, bob, @charlie (comma- or space-separated; up to 20)"
                  rows={2}
                  className="w-full text-sm border border-gray-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-1 focus:ring-amber-400 resize-y"
                  disabled={handlesRunning}
                />
                <span className="text-xs text-gray-500">
                  {dryRunUseUnsaved
                    ? 'Scores specific accounts using your unsaved changes — no changes will be made.'
                    : isDirty
                      ? 'Scores by handle using saved settings — unsaved edits above are ignored.'
                      : 'Scores specific local accounts by handle — no changes will be made and the max-age filter is bypassed.'}
                </span>
              </div>
            </div>
            {dryRunError && (
              <div className="flex items-start justify-between gap-3 bg-red-50 border border-red-200 text-red-700 text-sm px-3 py-2 rounded-lg">
                <span><span className="font-semibold">Dry run failed:</span> {dryRunError}</span>
                <button onClick={() => setDryRunError(null)} className="text-xs text-red-400 hover:text-red-700 flex-shrink-0">✕</button>
              </div>
            )}
          </div>
          {rateLimits && (
            <div className="pt-1">
              <div className="flex items-center gap-2.5">
                <div className="flex-1 h-1 bg-gray-200 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      rateLimits.remaining < 50 ? 'bg-red-500' :
                      rateLimits.remaining < 150 ? 'bg-amber-400' :
                      'bg-gray-400'
                    }`}
                    style={{ width: `${((rateLimits.limit - rateLimits.remaining) / rateLimits.limit) * 100}%` }}
                  />
                </div>
                <span className={`text-xs whitespace-nowrap ${rateLimits.remaining < 150 ? 'text-amber-600' : 'text-gray-400'}`}>
                  {rateLimits.limit - rateLimits.remaining}/{rateLimits.limit} API requests · resets {formatTimeRemaining(new Date(rateLimits.reset), now)}
                </span>
              </div>
              {rateLimits.remaining < 150 && config?.enabled && (
                <p className="text-xs text-amber-600 mt-0.5">Budget near scanner threshold — scheduled scan may defer.</p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Run result panel */}
      {lastResult !== null && (
        <div ref={resultPanelRef}>
          <ScanResultPanel
            lastResult={lastResult}
            instanceUrl={instanceUrl}
            appRole={appRole}
            onDismiss={() => setLastResult(null)}
          />
        </div>
      )}

      {/* Share bot scanner settings */}
      <div className="flex items-center gap-2 px-1">
        <button
          onClick={togglePublicProfile}
          disabled={saving}
          className={`relative inline-flex h-5 w-8 items-center rounded-full transition-colors disabled:opacity-50 flex-shrink-0 ${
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

      {(appRole === 'owner' || appRole === 'admin') && <TestSuitePanel />}

      {form.showSuspendWarning && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="bg-white rounded-lg shadow-xl max-w-md w-full mx-4 p-6 space-y-4">
            <h3 className="text-base font-semibold text-red-700">Enable account suspension?</h3>
            <p className="text-sm text-gray-700">
              Suspending a Mastodon account is <strong>destructive and partially irreversible</strong>:
            </p>
            <ul className="text-sm text-gray-700 space-y-1.5 list-disc list-inside">
              <li>The account's posts and follow relationships are <strong>scheduled for deletion</strong></li>
              <li>Your instance sends <code className="bg-gray-100 px-1 rounded text-xs">Delete</code> activities to all federated servers, asking them to remove the data too</li>
              <li>Once those deletions propagate across the network, <strong>they cannot be recalled</strong> even if you unsuspend the account</li>
            </ul>
            <p className="text-sm text-gray-500">
              Consider using <strong>Silence</strong> or <strong>Freeze</strong> instead — both are fully reversible with no network effects.
            </p>
            <div className="flex justify-end gap-3 pt-2">
              <button
                onClick={() => form.setShowSuspendWarning(false)}
                className="px-3 py-1.5 text-sm rounded border border-gray-300 text-gray-700 hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                onClick={form.confirmEnableSuspend}
                className="px-3 py-1.5 text-sm rounded bg-red-600 text-white hover:bg-red-700"
              >
                Enable suspend
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
