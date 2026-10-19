import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiFetch } from '../lib/api.ts'
import type { ScannerConfig } from './scanner/types.ts'
import type { ScannerStats } from '../../server/db/scanner-stats.ts'
import type { AccountScanResult } from '../../server/db/account-scan-results.ts'
import type { ScannerActionEntry } from '../../shared/scanner-action-types.ts'
import { ActionBadge, ScoreBadge } from './scanner/Badges.tsx'

function timeAgo(value: string | number | null | undefined): string {
  if (value == null) return 'Never'
  const ts = typeof value === 'number' ? value * 1000 : new Date(value).getTime()
  if (isNaN(ts)) return 'Never'
  const diff = Math.floor((Date.now() - ts) / 1000)
  if (diff < 5) return 'just now'
  if (diff < 60) return `${diff}s ago`
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`
  return `${Math.floor(diff / 86400)}d ago`
}

function nextRunIn(lastRunAt: string | null, intervalMinutes: number): string {
  if (!lastRunAt) return 'soon'
  const nextMs = new Date(lastRunAt).getTime() + intervalMinutes * 60_000
  const diffMs = nextMs - Date.now()
  if (diffMs <= 0) return 'soon'
  const diffMin = Math.ceil(diffMs / 60_000)
  if (diffMin < 60) return `in ${diffMin}m`
  return `in ${Math.floor(diffMin / 60)}h ${diffMin % 60}m`
}

interface StatTileProps { label: string; value: number; sub?: boolean }
function StatTile({ label, value, sub }: StatTileProps) {
  return (
    <div className={`rounded-xl border p-4 ${sub ? 'border-gray-100 bg-gray-50' : 'border-gray-200 bg-white'}`}>
      <p className={`text-xs font-medium mb-1 ${sub ? 'text-gray-400' : 'text-gray-500'}`}>{label}</p>
      <p className={`text-2xl font-bold tabular-nums ${value === 0 ? 'text-gray-300' : sub ? 'text-gray-500' : 'text-gray-900'}`}>
        {value.toLocaleString()}
      </p>
      <p className="text-xs text-gray-400 mt-0.5">this week</p>
    </div>
  )
}

export default function OverviewTab({ instanceUrl }: { instanceUrl: string }) {
  const hostname = new URL(instanceUrl).hostname

  const [config, setConfig] = useState<ScannerConfig | null>(null)
  const [stats, setStats] = useState<ScannerStats | null>(null)
  const [scanResults, setScanResults] = useState<AccountScanResult[] | null>(null)
  const [recentActions, setRecentActions] = useState<ScannerActionEntry[] | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    Promise.all([
      apiFetch('/api/scanner/config').then(r => r.ok ? r.json() : null),
      apiFetch('/api/scanner/stats').then(r => r.ok ? r.json() : null),
      apiFetch('/api/scanner/scan-results').then(r => r.ok ? r.json() : null),
      apiFetch('/api/scanner/actions?limit=5').then(r => r.ok ? r.json() : null),
    ]).then(([cfg, st, results, actions]) => {
      if (cancelled) return
      setConfig(cfg)
      setStats(st)
      setScanResults(results ?? [])
      setRecentActions(actions?.entries ?? [])
      setLoading(false)
    }).catch(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [instanceUrl])

  const recentSignups = (scanResults ?? []).filter(r => r.predicted_action === 'none')
  const monitoredCount = (scanResults ?? []).length

  if (loading) {
    return <div className="text-center py-20 text-gray-400 text-sm">Loading…</div>
  }

  const scannerEnabled = config?.enabled ?? false
  const isScanning = config?.is_scanning ?? false
  const lastRunAt = config?.last_run_at ?? null
  const lastRunError = config?.last_run_error ?? null
  const intervalMinutes = config?.interval_minutes ?? 60

  return (
    <div className="space-y-6 max-w-4xl">
      <h2 className="text-xl font-bold text-gray-900">Overview</h2>

      {/* Scanner status card */}
      <div className="bg-white border border-gray-200 rounded-xl p-5">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <p className="text-sm font-semibold text-gray-800">Bot Scanner</p>
              {isScanning ? (
                <span className="flex items-center gap-1.5 text-xs text-blue-600 font-medium">
                  <span className="relative flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75" />
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-blue-500" />
                  </span>
                  Scanning now
                </span>
              ) : scannerEnabled ? (
                <span className="flex items-center gap-1.5 text-xs text-green-600 font-medium">
                  <span className="inline-flex rounded-full h-2 w-2 bg-green-500" />
                  Active
                </span>
              ) : (
                <span className="flex items-center gap-1.5 text-xs text-gray-400 font-medium">
                  <span className="inline-flex rounded-full h-2 w-2 bg-gray-300" />
                  Disabled
                </span>
              )}
            </div>
            <div className="flex items-center gap-4 text-xs text-gray-500">
              <span>Last run: <span className="text-gray-700">{timeAgo(lastRunAt)}</span></span>
              {scannerEnabled && !isScanning && lastRunAt && (
                <span>Next run: <span className="text-gray-700">{nextRunIn(lastRunAt, intervalMinutes)}</span></span>
              )}
              {monitoredCount > 0 && (
                <span>Monitoring: <span className="text-gray-700">{monitoredCount.toLocaleString()} accounts</span></span>
              )}
            </div>
          </div>
          <Link
            to={`/${hostname}/bot_scanner`}
            className="text-xs text-indigo-600 hover:underline shrink-0"
          >
            Scanner settings →
          </Link>
        </div>

        {lastRunError && (
          <div className="mt-3 rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">
            <span className="font-semibold">Last run error: </span>{lastRunError}
          </div>
        )}
      </div>

      {/* This week stats */}
      {stats && (
        <div>
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2.5">This week</p>
          {stats.week.checked === 0 ? (
            <div className={`rounded-xl border p-4 flex items-center gap-3 ${scannerEnabled ? 'border-green-100 bg-green-50/60' : 'border-gray-200 bg-gray-50'}`}>
              <span className={`text-xl ${scannerEnabled ? '' : 'grayscale opacity-60'}`} aria-hidden>🛡️</span>
              <div>
                <p className={`text-sm font-semibold ${scannerEnabled ? 'text-green-800' : 'text-gray-700'}`}>
                  {scannerEnabled ? 'Scanner armed and watching' : 'Scanner is off'}
                </p>
                <p className="text-xs text-gray-500 mt-0.5">
                  {scannerEnabled
                    ? 'Monitoring new signups and reported posts. Weekly stats appear here after the first scan.'
                    : 'Enable the scanner to start protecting your instance.'}
                </p>
              </div>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                <StatTile label="Checked" value={stats.week.checked} />
                <StatTile label="Actioned" value={stats.week.actioned} />
                <StatTile label="↳ Silenced" value={stats.week.silenced} sub />
                <StatTile label="↳ Frozen" value={stats.week.frozen} sub />
                <StatTile label="↳ Suspended" value={stats.week.suspended} sub />
              </div>
              <div className="mt-2 text-right">
                <Link to={`/${hostname}/scanner_stats`} className="text-xs text-indigo-600 hover:underline">
                  Full stats →
                </Link>
              </div>
            </>
          )}
        </div>
      )}

      {/* Two-column: recent signups + recent actions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">

        {/* Recent signups */}
        <div className="bg-white border border-gray-200 rounded-xl p-5">
          <div className="flex items-baseline justify-between mb-3">
            <h3 className="text-sm font-semibold text-gray-800">
              Recent signups
              {recentSignups.length > 0 && (
                <span className="ml-2 text-xs font-normal text-gray-400">{recentSignups.length}</span>
              )}
            </h3>
            <Link to={`/${hostname}/review_log`} className="text-xs text-indigo-600 hover:underline">
              Review Log →
            </Link>
          </div>

          {recentSignups.length === 0 ? (
            <div className="py-6 text-center">
              <span className="text-2xl text-gray-300" aria-hidden>🌱</span>
              <p className="text-sm font-medium text-gray-600 mt-1">No recent signups</p>
              <p className="text-xs text-gray-400 mt-0.5">New accounts the scanner checks will appear here</p>
            </div>
          ) : (
            <ul className="divide-y divide-gray-50">
              {recentSignups.slice(0, 7).map(r => (
                <li key={r.account_id} className="py-2 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-gray-800 truncate">
                      @{r.username ?? r.account_id}
                    </p>
                    <p className="text-xs text-gray-400">{timeAgo(r.scanned_at)}</p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <ScoreBadge score={r.score} />
                  </div>
                </li>
              ))}
              {recentSignups.length > 7 && (
                <li className="pt-2">
                  <Link to={`/${hostname}/review_log`} className="text-xs text-indigo-600 hover:underline">
                    +{recentSignups.length - 7} more in Review Log
                  </Link>
                </li>
              )}
            </ul>
          )}
        </div>

        {/* Recent actions */}
        <div className="bg-white border border-gray-200 rounded-xl p-5">
          <div className="flex items-baseline justify-between mb-3">
            <h3 className="text-sm font-semibold text-gray-800">Recent actions</h3>
            <Link to={`/${hostname}/scanner_actions`} className="text-xs text-indigo-600 hover:underline">
              Action Log →
            </Link>
          </div>

          {!recentActions || recentActions.length === 0 ? (
            <div className="py-6 text-center">
              <span className="text-2xl text-gray-300" aria-hidden>🕊️</span>
              <p className="text-sm font-medium text-gray-600 mt-1">Nothing to report</p>
              <p className="text-xs text-gray-400 mt-0.5">Actions you or the scanner take will appear here</p>
            </div>
          ) : (
            <ul className="divide-y divide-gray-50">
              {recentActions.map(entry => (
                <li key={entry.id} className="py-2 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-gray-800 truncate">
                      @{entry.username ?? entry.account_id}
                    </p>
                    <p className="text-xs text-gray-400">
                      {entry.source === 'admin' ? `by ${entry.actor_username ?? 'admin'}` : 'by scanner'}
                      {' · '}{timeAgo(entry.actioned_at)}
                    </p>
                  </div>
                  <div className="shrink-0">
                    <ActionBadge action={entry.action} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}
