import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiFetch } from '../../lib/api.ts'
import { signalKeyForLabel } from '../../../shared/scanner-signal-labels.ts'
import { isScannerExtraSignal } from '../../lib/scannerExtraSections.tsx'
import { SIGNAL_FOCUS_PARAM, signalFilterText } from './scoring-signal-defs.ts'
import { MonthNav, YearNav, wrapMonth } from './StatsCharts.tsx'

// `reason` is already a human-readable label, resolved and merged server-side
// (getAppScannerReasonCounts); the panel just renders it.
interface ReasonCount {
  reason: string
  count: number
}

interface ReasonCountsData {
  counts: ReasonCount[]
  debug: { total_actioned: number; has_signals: number }
}

// "Top scoring signals on actioned accounts," with a Month/Year/All
// window. Shared by the app-admin stats page (with an instanceId filter)
// and the per-instance stats page (endpoint already scoped, so omitted).
// With `scannerPath`, each row links to that signal's check on the scanner page.
export default function SignalBreakdownPanel({
  endpoint,
  instanceId,
  scannerPath,
}: {
  endpoint: string
  instanceId?: string | null
  scannerPath?: string
}) {
  const now = new Date()
  const currentYear = now.getFullYear()
  const currentMonth = now.getMonth() + 1

  const [data, setData] = useState<ReasonCountsData | null>(null)
  const [view, setView] = useState<'month' | 'year' | 'all'>('month')
  const [year, setYear] = useState(currentYear)
  const [month, setMonth] = useState(currentMonth)

  // Monotonic request id so out-of-order responses (rapid stepping or an
  // instance-filter change that refires this fetch) can't paint a stale window.
  const reqRef = useRef(0)
  const fetchCounts = useCallback(async (v: 'month' | 'year' | 'all', y: number, m: number) => {
    const params = new URLSearchParams()
    if (instanceId != null) params.set('instance_id', String(instanceId))
    if (v === 'month') { params.set('year', String(y)); params.set('month', String(m)) }
    else if (v === 'year') { params.set('year', String(y)) }
    const id = ++reqRef.current
    const res = await apiFetch(`${endpoint}?${params.toString()}`)
    const d = res.ok ? await res.json() : { counts: [], debug: { total_actioned: 0, has_signals: 0 } }
    if (id === reqRef.current) setData(d)
  }, [endpoint, instanceId])

  // Show "Loading…" immediately when the data source changes (endpoint or instance).
  useEffect(() => {
    setData(null)
  }, [endpoint, instanceId])

  // Immediate fetch on any view/nav/source change.
  useEffect(() => {
    fetchCounts(view, year, month)
  }, [fetchCounts, view, year, month])

  // 60-second polling interval — keyed only on fetchCounts (endpoint/instanceId),
  // so navigating months doesn't reset the clock. Reads current nav params via ref
  // to avoid stale closures in the interval callback.
  const navRef = useRef({ view, year, month })
  useEffect(() => {
    navRef.current = { view, year, month }
  }, [view, year, month])
  useEffect(() => {
    const t = setInterval(() => {
      const { view: v, year: y, month: m } = navRef.current
      fetchCounts(v, y, m)
    }, 60_000)
    return () => clearInterval(t)
  }, [fetchCounts])

  const stepMonth = (dir: 1 | -1) => {
    const w = wrapMonth(year, month, dir)
    setYear(w.year); setMonth(w.month)
  }

  const counts = data?.counts ?? null
  const debug = data?.debug ?? null
  const totalActioned = debug?.total_actioned ?? 0
  const max = counts && counts.length > 0 ? (counts[0].count / Math.max(totalActioned, 1)) * 100 : 1

  return (
    <div className="bg-white border border-gray-200 rounded-xl p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-gray-700">Top scoring signals on actioned accounts</h3>
        <div className="flex items-center gap-3">
          <div className="flex rounded-md border border-gray-200 overflow-hidden text-xs">
            {(['month', 'year', 'all'] as const).map(v => (
              <button
                key={v}
                onClick={() => setView(v)}
                className={`px-2.5 py-1 capitalize ${view === v ? 'bg-gray-100 text-gray-800 font-medium' : 'text-gray-400 hover:bg-gray-50'}`}
              >
                {v === 'all' ? 'All time' : v}
              </button>
            ))}
          </div>
          {view === 'month' && (
            <MonthNav year={year} month={month} maxYear={currentYear} maxMonth={currentMonth} onStep={stepMonth} />
          )}
          {view === 'year' && (
            <YearNav year={year} maxYear={currentYear} onStep={(d) => setYear(prev => prev + d)} />
          )}
        </div>
      </div>
      {counts === null ? (
        <p className="text-xs text-gray-400 py-2">Loading…</p>
      ) : counts.length === 0 ? (
        <div className="space-y-1">
          <p className="text-xs text-gray-400">No data yet.</p>
          {debug && (
            <p className="text-xs text-gray-300 font-mono">
              debug: {debug.total_actioned} actioned, {debug.has_signals} with signals
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
          {counts.map(({ reason, count }) => {
            const pct = totalActioned > 0 ? (count / totalActioned) * 100 : 0
            const key = signalKeyForLabel(reason)
            // Signals from a deployment's extra sections (SaaS cross-instance) render gold.
            const cross = !!key && isScannerExtraSignal(key)
            const href = scannerPath && key && signalFilterText(key)
              ? `${scannerPath}?${SIGNAL_FOCUS_PARAM}=${encodeURIComponent(key)}`
              : null
            const row = (
              <>
                <span className={`w-64 text-right shrink-0 truncate ${cross ? 'text-amber-600' : 'text-gray-500'} ${href ? 'group-hover:underline' : ''}`} title={reason}>{reason}</span>
                <div className="flex-1 bg-gray-100 rounded-full h-2 overflow-hidden">
                  <div className={`h-full rounded-full ${cross ? 'bg-amber-400' : 'bg-indigo-400'}`} style={{ width: `${(pct / max) * 100}%` }} />
                </div>
              </>
            )
            return (
              <div key={reason} className="flex items-center gap-3 text-xs">
                {href
                  ? <Link to={href} className="group flex flex-1 min-w-0 items-center gap-3" aria-label={`Configure "${reason}" in the bot scanner`}>{row}</Link>
                  : row}
                <span className="w-14 tabular-nums text-gray-700 text-right">{pct.toFixed(2)}%</span>
              </div>
            )
          })}
          <p className="text-xs text-gray-400 pt-1">% of {totalActioned.toLocaleString()} actioned accounts</p>
        </div>
      )}
    </div>
  )
}
