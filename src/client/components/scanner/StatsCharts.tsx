import {
  BarChart, Bar, LineChart, Line,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer,
} from 'recharts'
import type { ScannerStatsHistoryRow } from './types.ts'
import { formatDate } from '../../lib/formatDate.ts'

export type ActionKey = 'silenced' | 'frozen' | 'suspended' | 'rejected' | 'approved'
export type ChartType = 'stacked' | 'grouped' | 'line'

export const ACTION_TYPES: { key: ActionKey; label: string; color: string }[] = [
  { key: 'silenced',  label: 'Silenced',  color: '#f59e0b' },
  { key: 'frozen',    label: 'Frozen',    color: '#6366f1' },
  { key: 'suspended', label: 'Suspended', color: '#ef4444' },
  { key: 'rejected',  label: 'Rejected',  color: '#8b5cf6' },
  { key: 'approved',  label: 'Approved',  color: '#10b981' },
]

export const MONTH_NUMS = ['01','02','03','04','05','06','07','08','09','10','11','12']

// Step a (year, month) by ±1 month, rolling over the year boundary.
export function wrapMonth(year: number, month: number, dir: 1 | -1): { year: number; month: number } {
  let m = month + dir, y = year
  if (m > 12) { m = 1; y++ }
  if (m < 1)  { m = 12; y-- }
  return { year: y, month: m }
}

const TOOLTIP_STYLE = { fontSize: 12, borderRadius: 8, border: '1px solid #e5e7eb' }
const AXIS_TICK = { fontSize: 11, fill: '#9ca3af' }
const LEGEND_STYLE = { fontSize: 11, paddingTop: 8 }
const CHART_MARGIN = { top: 4, right: 4, left: -20, bottom: 0 }

export type ChartRow = ScannerStatsHistoryRow & { label: string }

export function emptyRow(period: string, label: string): ChartRow {
  return {
    label, period, runs: 0, checked: 0, actioned: 0, silenced: 0, frozen: 0, suspended: 0, rejected: 0, approved: 0,
    ipqs_api_calls: 0, ipqs_cache_hits: 0,
  }
}

export function YearNav({ year, maxYear, onStep }: { year: number; maxYear: number; onStep: (d: 1 | -1) => void }) {
  return (
    <div className="flex items-center gap-1">
      <button onClick={() => onStep(-1)} className="p-1 rounded hover:bg-gray-100 text-gray-400 hover:text-gray-700" aria-label="Previous year">
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" /></svg>
      </button>
      <span className="text-xs font-medium text-gray-600 w-10 text-center">{year}</span>
      <button onClick={() => onStep(1)} disabled={year >= maxYear} className="p-1 rounded hover:bg-gray-100 text-gray-400 hover:text-gray-700 disabled:opacity-30 disabled:cursor-not-allowed" aria-label="Next year">
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" /></svg>
      </button>
    </div>
  )
}

export function MonthNav({ year, month, maxYear, maxMonth, onStep }: {
  year: number; month: number; maxYear: number; maxMonth: number; onStep: (d: 1 | -1) => void
}) {
  const atMax = year === maxYear && month === maxMonth
  const label = formatDate(new Date(year, month - 1, 2), { month: 'long', year: 'numeric' })
  return (
    <div className="flex items-center gap-1">
      <button onClick={() => onStep(-1)} className="p-1 rounded hover:bg-gray-100 text-gray-400 hover:text-gray-700" aria-label="Previous month">
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" /></svg>
      </button>
      <span className="text-xs font-medium text-gray-600 w-28 text-center">{label}</span>
      <button onClick={() => onStep(1)} disabled={atMax} className="p-1 rounded hover:bg-gray-100 text-gray-400 hover:text-gray-700 disabled:opacity-30 disabled:cursor-not-allowed" aria-label="Next month">
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" /></svg>
      </button>
    </div>
  )
}

export function ChartControls({ visibleActions, onToggleAction, chartType, onChartType }: {
  visibleActions: Set<ActionKey>
  onToggleAction: (k: ActionKey) => void
  chartType: ChartType
  onChartType: (t: ChartType) => void
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {ACTION_TYPES.map(({ key, label, color }) => {
        const on = visibleActions.has(key)
        return (
          <button
            key={key}
            onClick={() => onToggleAction(key)}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs border transition-colors ${on ? 'text-gray-700 border-gray-300 bg-white' : 'text-gray-400 border-gray-200 bg-gray-50'}`}
          >
            <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: on ? color : '#d1d5db' }} />
            {label}
          </button>
        )
      })}
      <div className="flex rounded-md border border-gray-200 overflow-hidden text-xs ml-1">
        {([['stacked', 'Stacked'], ['grouped', 'Grouped'], ['line', 'Line']] as [ChartType, string][]).map(([t, lbl]) => (
          <button key={t} onClick={() => onChartType(t)} className={`px-2.5 py-1 ${chartType === t ? 'bg-gray-100 text-gray-800 font-medium' : 'text-gray-400 hover:bg-gray-50'}`}>{lbl}</button>
        ))}
      </div>
    </div>
  )
}

export function ChecksChart({ data }: { data: ChartRow[] }) {
  return (
    <ResponsiveContainer width="100%" height={220}>
      <BarChart data={data} margin={CHART_MARGIN}>
        <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" />
        <XAxis dataKey="label" tick={AXIS_TICK} axisLine={false} tickLine={false} />
        <YAxis tick={AXIS_TICK} axisLine={false} tickLine={false} allowDecimals={false} />
        <Tooltip contentStyle={TOOLTIP_STYLE} />
        <Bar dataKey="checked" name="Checked" fill="#3b82f6" radius={[4, 4, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  )
}

export function ActionChart({ data, visibleActions, chartType }: { data: ChartRow[]; visibleActions: Set<ActionKey>; chartType: ChartType }) {
  const active = ACTION_TYPES.filter(t => visibleActions.has(t.key))

  if (chartType === 'line') {
    return (
      <ResponsiveContainer width="100%" height={220}>
        <LineChart data={data} margin={CHART_MARGIN}>
          <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" />
          <XAxis dataKey="label" tick={AXIS_TICK} axisLine={false} tickLine={false} />
          <YAxis tick={AXIS_TICK} axisLine={false} tickLine={false} allowDecimals={false} />
          <Tooltip contentStyle={TOOLTIP_STYLE} />
          <Legend wrapperStyle={LEGEND_STYLE} />
          {active.map(({ key, label, color }) => (
            <Line key={key} type="monotone" dataKey={key} name={label} stroke={color} strokeWidth={2} dot={false} />
          ))}
        </LineChart>
      </ResponsiveContainer>
    )
  }

  return (
    <ResponsiveContainer width="100%" height={220}>
      <BarChart data={data} margin={CHART_MARGIN}>
        <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" />
        <XAxis dataKey="label" tick={AXIS_TICK} axisLine={false} tickLine={false} />
        <YAxis tick={AXIS_TICK} axisLine={false} tickLine={false} allowDecimals={false} />
        <Tooltip contentStyle={TOOLTIP_STYLE} />
        <Legend wrapperStyle={LEGEND_STYLE} />
        {active.map(({ key, label, color }, i) => (
          <Bar
            key={key}
            dataKey={key}
            name={label}
            fill={color}
            stackId={chartType === 'stacked' ? 'a' : undefined}
            radius={chartType === 'stacked' && i === active.length - 1 ? [4, 4, 0, 0] : chartType === 'grouped' ? [4, 4, 0, 0] : undefined}
          />
        ))}
      </BarChart>
    </ResponsiveContainer>
  )
}
