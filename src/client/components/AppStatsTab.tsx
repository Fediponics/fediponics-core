import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../lib/api.ts'
import { formatDate } from '../lib/formatDate.ts'
import type { ScannerStats, ScannerStatsHistoryRow } from './scanner/types.ts'

import {
  MONTH_NUMS,
  type ActionKey, type ChartType, type ChartRow,
  emptyRow, wrapMonth, YearNav, MonthNav, ChartControls, ChecksChart, ActionChart,
} from './scanner/StatsCharts.tsx'
import SignalBreakdownPanel from './scanner/SignalBreakdownPanel.tsx'

type InstanceOption = { instance_id: string; instance_url: string }

function instanceQuery(instanceId: string | null): string {
  return instanceId != null ? `&instance_id=${instanceId}` : ''
}

export default function AppStatsTab({ instanceHost }: { instanceHost?: string | null }) {
  const now = new Date()
  const currentYear = now.getFullYear()
  const currentMonth = now.getMonth() + 1

  const [instances, setInstances] = useState<InstanceOption[]>([])
  const [selectedInstanceId, setSelectedInstanceId] = useState<string | null>(null)

  const [stats, setStats] = useState<ScannerStats | null>(null)
  const [statsHistory, setStatsHistory] = useState<ScannerStatsHistoryRow[] | null>(null)

  const [dailyData, setDailyData] = useState<ScannerStatsHistoryRow[]>([])
  const [dailyYear, setDailyYear] = useState(currentYear)
  const [dailyMonth, setDailyMonth] = useState(currentMonth)

  const [monthlyData, setMonthlyData] = useState<ScannerStatsHistoryRow[]>([])
  const [monthlyYear, setMonthlyYear] = useState(currentYear)

  const [visibleActions, setVisibleActions] = useState<Set<ActionKey>>(new Set(['silenced', 'frozen', 'suspended']))
  const [chartType, setChartType] = useState<ChartType>('stacked')
  const [actionView, setActionView] = useState<'daily' | 'monthly'>('daily')

  const toggleAction = (k: ActionKey) =>
    setVisibleActions(prev => { const next = new Set(prev); if (next.has(k)) { next.delete(k) } else { next.add(k) }; return next })

  const fetchStats = useCallback(async (instId: string | null) => {
    const q = instId != null ? `?instance_id=${instId}` : ''
    const res = await apiFetch(`/api/app/scanner/stats${q}`)
    if (res.ok) setStats(await res.json())
  }, [])

  const fetchHistory = useCallback(async (instId: string | null) => {
    const res = await apiFetch(`/api/app/scanner/stats/history?groupBy=month${instanceQuery(instId)}`)
    if (res.ok) setStatsHistory(await res.json())
  }, [])

  const fetchDaily = useCallback(async (y: number, m: number, instId: string | null) => {
    const res = await apiFetch(`/api/app/scanner/stats/daily?year=${y}&month=${m}${instanceQuery(instId)}`)
    if (res.ok) setDailyData(await res.json())
  }, [])

  const fetchMonthly = useCallback(async (y: number, instId: string | null) => {
    const res = await apiFetch(`/api/app/scanner/stats/monthly?year=${y}${instanceQuery(instId)}`)
    if (res.ok) setMonthlyData(await res.json())
  }, [])

  useEffect(() => {
    apiFetch('/api/app/instances?limit=500')
      .then(r => r.ok ? r.json() : null)
      .then(d => d && setInstances(d.instances))
  }, [])

  useEffect(() => {
    setStats(null)
    setStatsHistory(null)
    setDailyData([])
    setMonthlyData([])
    setDailyYear(currentYear)
    setDailyMonth(currentMonth)
    setMonthlyYear(currentYear)
    fetchStats(selectedInstanceId)
    fetchHistory(selectedInstanceId)
    fetchDaily(currentYear, currentMonth, selectedInstanceId)
    fetchMonthly(currentYear, selectedInstanceId)
    const t = setInterval(() => {
      fetchStats(selectedInstanceId)
      fetchDaily(currentYear, currentMonth, selectedInstanceId)
      fetchMonthly(currentYear, selectedInstanceId)
    }, 60_000)
    return () => clearInterval(t)
  }, [selectedInstanceId, fetchStats, fetchHistory, fetchDaily, fetchMonthly, currentYear, currentMonth])

  const stepDailyMonth = (dir: 1 | -1) => {
    const { year: y, month: m } = wrapMonth(dailyYear, dailyMonth, dir)
    setDailyMonth(m); setDailyYear(y); fetchDaily(y, m, selectedInstanceId)
  }

  const stepMonthlyYear = (dir: 1 | -1) => {
    const y = monthlyYear + dir
    setMonthlyYear(y); fetchMonthly(y, selectedInstanceId)
  }


  const selectedInstance = instances.find(i => i.instance_id === selectedInstanceId)
  const selectedLabel = selectedInstance ? new URL(selectedInstance.instance_url).hostname : 'All instances'

  if (!stats) return <div className="text-center py-12 text-gray-400">Loading…</div>

  const isCurrentMonth = dailyYear === currentYear && dailyMonth === currentMonth

  const dailyChartData: ChartRow[] = (() => {
    const byDay = new Map(dailyData.map(r => [parseInt(r.period.slice(8), 10), r]))
    if (isCurrentMonth) {
      const days = new Date(dailyYear, dailyMonth, 0).getDate()
      return Array.from({ length: days }, (_, i) => {
        const day = i + 1
        const row = byDay.get(day)
        return row ? { ...row, label: String(day) } : emptyRow('', String(day))
      })
    }
    return dailyData.map(r => ({ ...r, label: String(parseInt(r.period.slice(8), 10)) }))
  })()

  const monthlyChartData: ChartRow[] = MONTH_NUMS.map(m => {
    const period = `${monthlyYear}-${m}`
    const row = monthlyData.find(r => r.period === period)
    const label = formatDate(new Date(period + '-02'), { month: 'short' })
    return row ? { ...row, label } : emptyRow(period, label)
  })

  const historyRows = statsHistory ? [...statsHistory].reverse() : null

  const controls = (
    <ChartControls
      visibleActions={visibleActions}
      onToggleAction={toggleAction}
      chartType={chartType}
      onChartType={setChartType}
    />
  )

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-bold text-gray-900">App Statistics</h2>
        <div className="flex items-center gap-2">
          <span className="text-xs text-gray-400">Filter by instance</span>
          <div className="relative">
            <select
              value={selectedInstanceId ?? ''}
              onChange={e => setSelectedInstanceId(e.target.value ? e.target.value : null)}
              className="text-sm border border-gray-200 rounded-lg pl-3 pr-8 py-1.5 bg-white text-gray-700 appearance-none cursor-pointer hover:border-gray-300 focus:outline-none focus:ring-2 focus:ring-indigo-300"
            >
              <option value="">All instances</option>
              {instances.map(inst => (
                <option key={inst.instance_id} value={inst.instance_id}>
                  {new URL(inst.instance_url).hostname}
                </option>
              ))}
            </select>
            <svg className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
            </svg>
          </div>
          {selectedInstanceId != null && (
            <button
              onClick={() => setSelectedInstanceId(null)}
              className="text-xs text-indigo-600 hover:underline"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {selectedInstanceId != null && (
        <p className="text-xs text-gray-400 -mt-4">Showing stats for <span className="font-medium text-gray-600">{selectedLabel}</span></p>
      )}

      {/* Summary table */}
      <div className="bg-white border border-gray-200 rounded-xl p-5 space-y-3">
        <h3 className="text-sm font-semibold text-gray-700">Summary</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right">
            <thead>
              <tr className="text-gray-400 border-b border-gray-100">
                <th className="text-left font-medium pb-2 pr-4 w-28"></th>
                {(['today', 'week', 'month', 'year', 'total'] as const).map(p => (
                  <th key={p} className="font-medium pb-2 px-3 capitalize">{p === 'week' ? '7 days' : p}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {([
                ['Runs',       'runs',      false],
                ['Checked',    'checked',   false],
                ['Actioned',   'actioned',  false],
                ['↳ Silenced', 'silenced',  true],
                ['↳ Frozen',   'frozen',    true],
                ['↳ Suspended','suspended', true],
              ] as [string, keyof typeof stats.total, boolean][]).map(([label, key, sub]) => (
                <tr key={key} className="hover:bg-gray-50/50">
                  <td className={`text-left py-1.5 pr-4 ${sub ? 'pl-2 text-gray-400' : 'font-medium text-gray-600'}`}>{label}</td>
                  {(['today', 'week', 'month', 'year', 'total'] as const).map(p => (
                    <td key={p} className={`py-1.5 px-3 tabular-nums ${sub ? 'text-gray-400' : 'text-gray-700'} ${stats[p][key] === 0 ? 'text-gray-300' : ''}`}>
                      {stats[p][key].toLocaleString()}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Scoring signal breakdown */}
      <SignalBreakdownPanel endpoint="/api/app/scanner/stats/action-counts" instanceId={selectedInstanceId} scannerPath={instanceHost && selectedLabel === instanceHost ? `/${instanceHost}/bot_scanner` : undefined} />

      {/* Actions chart */}
      <div className="bg-white border border-gray-200 rounded-xl p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <div className="flex rounded-md border border-gray-200 overflow-hidden text-xs">
              {(['daily', 'monthly'] as const).map(v => (
                <button key={v} onClick={() => setActionView(v)} className={`px-2.5 py-1 capitalize ${actionView === v ? 'bg-gray-100 text-gray-800 font-medium' : 'text-gray-400 hover:bg-gray-50'}`}>{v}</button>
              ))}
            </div>
            <h3 className="text-sm font-semibold text-gray-700">Actions</h3>
            {actionView === 'daily'
              ? <MonthNav year={dailyYear} month={dailyMonth} maxYear={currentYear} maxMonth={currentMonth} onStep={stepDailyMonth} />
              : <YearNav year={monthlyYear} maxYear={currentYear} onStep={stepMonthlyYear} />
            }
          </div>
          {controls}
        </div>
        {actionView === 'daily'
          ? (dailyChartData.length === 0
              ? <p className="text-xs text-gray-400 py-6 text-center">No data for this month.</p>
              : <ActionChart data={dailyChartData} visibleActions={visibleActions} chartType={chartType} />)
          : <ActionChart data={monthlyChartData} visibleActions={visibleActions} chartType={chartType} />
        }
      </div>

      {/* Daily checks chart */}
      <div className="bg-white border border-gray-200 rounded-xl p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <h3 className="text-sm font-semibold text-gray-700">Daily checks</h3>
            <MonthNav year={dailyYear} month={dailyMonth} maxYear={currentYear} maxMonth={currentMonth} onStep={stepDailyMonth} />
          </div>
        </div>
        {dailyChartData.length === 0
          ? <p className="text-xs text-gray-400 py-6 text-center">No data for this month.</p>
          : <ChecksChart data={dailyChartData} />
        }
      </div>

      {/* History table */}
      <div className="bg-white border border-gray-200 rounded-xl p-5 space-y-3">
        <h3 className="text-sm font-semibold text-gray-700">History</h3>
        {historyRows === null ? (
          <p className="text-xs text-gray-400 py-2">Loading…</p>
        ) : historyRows.length === 0 ? (
          <p className="text-xs text-gray-400 py-2">No history yet — data accumulates as the scanner runs.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead>
                <tr className="text-gray-400 border-b border-gray-100">
                  <th className="text-left font-medium pb-2 pr-4">Period</th>
                  <th className="font-medium pb-2 px-3">Runs</th>
                  <th className="font-medium pb-2 px-3">Checked</th>
                  <th className="font-medium pb-2 px-3">Actioned</th>
                  <th className="font-medium pb-2 px-3">Silenced</th>
                  <th className="font-medium pb-2 px-3">Frozen</th>
                  <th className="font-medium pb-2 px-3">Suspended</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {historyRows.map(row => (
                  <tr key={row.period} className="hover:bg-gray-50/50">
                    <td className="text-left py-1.5 pr-4 font-medium text-gray-600">
                      {formatDate(new Date(row.period + '-02'), { month: 'short', year: 'numeric' })}
                    </td>
                    <td className={`py-1.5 px-3 tabular-nums ${row.runs      === 0 ? 'text-gray-300' : 'text-gray-700'}`}>{row.runs.toLocaleString()}</td>
                    <td className={`py-1.5 px-3 tabular-nums ${row.checked   === 0 ? 'text-gray-300' : 'text-gray-700'}`}>{row.checked.toLocaleString()}</td>
                    <td className={`py-1.5 px-3 tabular-nums ${row.actioned  === 0 ? 'text-gray-300' : 'text-gray-700'}`}>{row.actioned.toLocaleString()}</td>
                    <td className={`py-1.5 px-3 tabular-nums ${row.silenced  === 0 ? 'text-gray-300' : 'text-gray-500'}`}>{row.silenced.toLocaleString()}</td>
                    <td className={`py-1.5 px-3 tabular-nums ${row.frozen    === 0 ? 'text-gray-300' : 'text-gray-500'}`}>{row.frozen.toLocaleString()}</td>
                    <td className={`py-1.5 px-3 tabular-nums ${row.suspended === 0 ? 'text-gray-300' : 'text-red-500'}`}>{row.suspended.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
