import { useState, type ReactNode } from 'react'
import { apiSend, alertApiError, friendlyApiError, HandledApiError } from '../lib/api.ts'

// Building blocks shared by the app-admin cache pages.

export function CachePage({ title, description, loading, error, children }: {
  title: string
  description: ReactNode
  loading: boolean
  error: string
  children: ReactNode
}) {
  if (loading) return <div className="text-sm text-gray-400">Loading…</div>
  if (error) return <div className="text-sm text-red-500">{error}</div>
  return (
    <div className="max-w-lg space-y-6">
      <div>
        <h2 className="text-base font-semibold text-gray-900">{title}</h2>
        <p className="mt-1 text-sm text-gray-500">{description}</p>
      </div>
      {children}
    </div>
  )
}

export function StatList({ children }: { children: ReactNode }) {
  return <div className="rounded-xl border border-gray-200 divide-y divide-gray-100">{children}</div>
}

export function StatRow({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="px-4 py-3 flex items-center justify-between">
      <span className="text-sm text-gray-600">
        {label}{hint && <> <span className="text-gray-400 font-normal">({hint})</span></>}
      </span>
      {children}
    </div>
  )
}

const NUMBER_INPUT = 'w-32 border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500'

// TTL and row-cap form; PUTs `{ ttl_days, [rowsKey]: n }` to `${endpoint}/settings`.
export function CacheSettingsForm({ endpoint, ttlDays, maxRows, rowsKey, rowsLabel, onSaved }: {
  endpoint: string
  ttlDays: number
  maxRows: number
  rowsKey: string
  rowsLabel: string
  onSaved: () => Promise<void>
}) {
  const [ttl, setTtl] = useState(String(ttlDays))
  const [rows, setRows] = useState(String(maxRows))
  const [saving, setSaving] = useState(false)
  const [saveMsg, setSaveMsg] = useState('')
  // Follow new server values after a reload, so a save can't revert them,
  // except in a field the admin has edited.
  const [shown, setShown] = useState({ ttlDays, maxRows })
  if (shown.ttlDays !== ttlDays || shown.maxRows !== maxRows) {
    if (ttl === String(shown.ttlDays)) setTtl(String(ttlDays))
    if (rows === String(shown.maxRows)) setRows(String(maxRows))
    setShown({ ttlDays, maxRows })
  }

  const save = async () => {
    setSaving(true)
    setSaveMsg('')
    try {
      await apiSend(`${endpoint}/settings`, { method: 'PUT', json: { ttl_days: Number(ttl), [rowsKey]: Number(rows) } })
      setSaveMsg('Saved')
      await onSaved()
    } catch (e) {
      if (!(e instanceof HandledApiError)) setSaveMsg(friendlyApiError(e instanceof Error ? e.message : 'Error saving'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-4">
      <h3 className="text-sm font-semibold text-gray-700">Cache settings</h3>
      <div className="space-y-3">
        <div>
          <label className="block text-sm text-gray-600 mb-1">
            TTL (days): entries unused longer than this are expired
          </label>
          <input type="number" min={1} max={14} value={ttl} onChange={e => setTtl(e.target.value)} className={NUMBER_INPUT} />
        </div>
        <div>
          <label className="block text-sm text-gray-600 mb-1">
            {rowsLabel}: oldest unused entries are deleted when this is exceeded
          </label>
          <input type="number" min={100} max={50000} value={rows} onChange={e => setRows(e.target.value)} className={NUMBER_INPUT} />
        </div>
      </div>
      <div className="flex items-center gap-3">
        <button
          onClick={save}
          disabled={saving}
          className="px-4 py-1.5 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 disabled:opacity-50 transition-colors"
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
        {saveMsg && (
          <span className={`text-sm ${saveMsg === 'Saved' ? 'text-green-600' : 'text-red-500'}`}>{saveMsg}</span>
        )}
      </div>
    </div>
  )
}

const PURGE_TONES = {
  danger: 'border-red-300 text-red-600 hover:bg-red-50',
  neutral: 'border-gray-300 text-gray-700 hover:bg-gray-50',
}

// POSTs to `path`, after `confirmText` is accepted when given, then calls onDone.
export function PurgeButton({ path, count, label, confirmText, title, tone = 'danger', onDone }: {
  path: string
  count: number
  label: string
  confirmText?: string
  title?: string
  tone?: keyof typeof PURGE_TONES
  onDone: () => Promise<void>
}) {
  const [purging, setPurging] = useState(false)
  const purge = async () => {
    if (confirmText && !confirm(confirmText)) return
    setPurging(true)
    try {
      await apiSend(path, { method: 'POST' })
    } catch (err) {
      alertApiError(err, 'Purge failed')
      return
    } finally {
      setPurging(false)
    }
    await onDone()
  }
  return (
    <button
      onClick={purge}
      disabled={purging || count === 0}
      title={title}
      className={`px-4 py-1.5 rounded-lg border text-sm font-medium disabled:opacity-40 transition-colors ${PURGE_TONES[tone]}`}
    >
      {purging ? 'Purging…' : label}
    </button>
  )
}
