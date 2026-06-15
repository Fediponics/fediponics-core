import { useEffect, useState } from 'react'
import { apiFetch } from '../../lib/api.ts'
import type { TestSuiteStatus, TestSuiteResult, TestSuiteAccountResult, TestSuiteMetrics } from './types.ts'
import { ScoreBadge, ActionBadge } from './Badges.tsx'

function MetricsTable({ defaultM, currentM }: { defaultM: TestSuiteMetrics; currentM: TestSuiteMetrics }) {
  const pct = (n: number) => `${Math.round(n * 100)}%`
  const delta = (current: number, base: number) => {
    if (Math.abs(current - base) < 0.005) return <span className="ml-1.5 text-xs text-gray-400">(=)</span>
    return current > base
      ? <span className="ml-1.5 text-xs text-indigo-500 font-medium">(+)</span>
      : <span className="ml-1.5 text-xs text-orange-500 font-medium">(-)</span>
  }

  return (
    <table className="text-xs w-full border-collapse">
      <thead>
        <tr className="text-left text-gray-400 uppercase tracking-wide">
          <th className="pb-1 pr-4 font-medium"></th>
          <th className="pb-1 pr-3 font-medium">Default</th>
          <th className="pb-1 font-medium">Your config</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-gray-50">
        <tr>
          <td className="py-1 pr-4 text-gray-500">Precision</td>
          <td className="py-1 pr-3 text-gray-700">{pct(defaultM.precision)}</td>
          <td className="py-1 text-gray-700">{pct(currentM.precision)}{delta(currentM.precision, defaultM.precision)}</td>
        </tr>
        <tr>
          <td className="py-1 pr-4 text-gray-500">Recall</td>
          <td className="py-1 pr-3 text-gray-700">{pct(defaultM.recall)}</td>
          <td className="py-1 text-gray-700">{pct(currentM.recall)}{delta(currentM.recall, defaultM.recall)}</td>
        </tr>
        <tr>
          <td className="py-1 pr-4 text-gray-500">F1</td>
          <td className="py-1 pr-3 text-gray-700">{pct(defaultM.f1)}</td>
          <td className="py-1 text-gray-700">{pct(currentM.f1)}{delta(currentM.f1, defaultM.f1)}</td>
        </tr>
        <tr>
          <td className="py-1 pr-4 text-gray-500">TP / FP</td>
          <td className="py-1 pr-3 text-gray-700">{defaultM.tp} / {defaultM.fp}</td>
          <td className="py-1 text-gray-700">{currentM.tp} / {currentM.fp}</td>
        </tr>
        <tr>
          <td className="py-1 pr-4 text-gray-500">FN / TN</td>
          <td className="py-1 pr-3 text-gray-700">{defaultM.fn} / {defaultM.tn}</td>
          <td className="py-1 text-gray-700">{currentM.fn} / {currentM.tn}</td>
        </tr>
      </tbody>
    </table>
  )
}

function CorrectBadge({ correct }: { correct: boolean | null }) {
  if (correct === null) return <span className="text-gray-300 text-xs">—</span>
  return correct
    ? <span className="text-green-500 text-sm" title="Correct">✓</span>
    : <span className="text-red-500 text-sm" title="Incorrect">✗</span>
}

function AccountRow({ r }: { r: TestSuiteAccountResult }) {
  const [open, setOpen] = useState(false)
  const differs = r.default_action !== r.current_action || Math.abs(r.default_score - r.current_score) >= 5
  const anyWrong = r.default_correct === false || r.current_correct === false

  return (
    <>
      <tr
        onClick={() => setOpen(!open)}
        className={`cursor-pointer text-xs border-b border-gray-50 hover:bg-gray-50 ${anyWrong ? 'bg-red-50 hover:bg-red-100' : differs ? 'bg-amber-50 hover:bg-amber-100' : ''}`}
      >
        <td className="py-1.5 pl-3 pr-2">
          <span className={`inline-block px-1.5 py-0.5 rounded text-xs font-medium ${r.label === 'flag' ? 'bg-red-100 text-red-600' : 'bg-green-100 text-green-600'}`}>
            {r.label}
          </span>
        </td>
        <td className="py-1.5 pr-3 font-mono text-gray-700">@{r.username}</td>
        <td className="py-1.5 pr-2"><ScoreBadge score={r.default_score} /></td>
        <td className="py-1.5 pr-3"><ActionBadge action={r.default_action} dry /></td>
        <td className="py-1.5 pr-2 text-center"><CorrectBadge correct={r.default_correct} /></td>
        <td className="py-1.5 pr-2"><ScoreBadge score={r.current_score} /></td>
        <td className="py-1.5 pr-3"><ActionBadge action={r.current_action} dry /></td>
        <td className="py-1.5 pr-3 text-center"><CorrectBadge correct={r.current_correct} /></td>
      </tr>
      {open && (
        <tr className="border-b border-gray-100">
          <td colSpan={8} className="px-3 py-2 bg-white">
            {r.note && <p className="text-xs text-indigo-600 mb-1.5 italic">{r.note}</p>}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <p className="text-xs font-semibold text-gray-500 mb-1">Default reasons</p>
                <ul className="space-y-0.5">
                  {r.default_reasons.map((reason, i) => (
                    <li key={i} className="text-xs text-gray-500">{reason}</li>
                  ))}
                  {r.default_reasons.length === 0 && <li className="text-xs text-gray-300">No signals triggered</li>}
                </ul>
              </div>
              <div>
                <p className="text-xs font-semibold text-gray-500 mb-1">Your config reasons</p>
                <ul className="space-y-0.5">
                  {r.current_reasons.map((reason, i) => (
                    <li key={i} className="text-xs text-gray-500">{reason}</li>
                  ))}
                  {r.current_reasons.length === 0 && <li className="text-xs text-gray-300">No signals triggered</li>}
                </ul>
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  )
}

export function TestSuitePanel() {
  const [status, setStatus] = useState<TestSuiteStatus | null>(null)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<TestSuiteResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    apiFetch('/api/scanner/test-suite/status')
      .then(r => r.json() as Promise<TestSuiteStatus>)
      .then(setStatus)
      .catch(() => {})
  }, [])

  const run = async () => {
    setRunning(true)
    setError(null)
    try {
      const r = await apiFetch('/api/scanner/test-suite/run', { method: 'POST' })
      if (!r.ok) {
        const body = await r.json() as { error?: string }
        setError(body.error ?? 'Unknown error')
        return
      }
      setResult(await r.json() as TestSuiteResult)
    } catch (e) {
      setError(String(e))
    } finally {
      setRunning(false)
    }
  }

  if (!status) return null

  // Sort: wrong first, then by worst current score
  const sorted = result
    ? [...result.accounts].sort((a, b) => {
        const aWrong = a.default_correct === false || a.current_correct === false ? 0 : 1
        const bWrong = b.default_correct === false || b.current_correct === false ? 0 : 1
        if (aWrong !== bWrong) return aWrong - bWrong
        return b.current_score - a.current_score
      })
    : []

  return (
    <div className="border border-gray-200 rounded-xl overflow-hidden mt-4">
      <div className="flex items-center justify-between px-4 py-3 bg-gray-50 border-b border-gray-200">
        <div>
          <span className="font-semibold text-sm text-gray-800">Test suite</span>
          {status.available
            ? <span className="text-xs text-gray-400 ml-2">{status.labeled} labeled / {status.total} total accounts</span>
            : <span className="text-xs text-red-400 ml-2">No test accounts — add some in the Test Accounts admin tab</span>
          }
        </div>
        <button
          onClick={run}
          disabled={running || !status.available || status.labeled === 0}
          className="px-3 py-1.5 bg-indigo-600 text-white text-xs rounded-lg hover:bg-indigo-700 disabled:opacity-50"
        >
          {running ? '⏳ Running…' : '▶ Run test suite'}
        </button>
      </div>

      {!status.available && (
        <div className="px-4 py-3 text-xs text-gray-500">
          No test accounts in the database. Add some via the Test Accounts tab in the Admin menu.
        </div>
      )}

      {status.available && status.labeled === 0 && (
        <div className="px-4 py-3 text-xs text-gray-500">
          Accounts found but none are labeled yet. Edit them in the Test Accounts admin tab and set each label to <code className="font-mono">flag</code> or <code className="font-mono">pass</code>.
        </div>
      )}

      {error && (
        <div className="px-4 py-2 text-xs text-red-600 bg-red-50 border-t border-red-100">{error}</div>
      )}

      {result && (
        <div>
          <div className="px-4 py-3 border-b border-gray-100">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">
              Results vs defaults
              <span className="ml-2 font-normal normal-case tracking-normal text-gray-400">(=) same &nbsp;(+) better &nbsp;(-) worse</span>
            </p>
            <MetricsTable defaultM={result.default_metrics} currentM={result.current_metrics} />
            <p className="text-xs text-gray-400 mt-2">
              Results are deterministic — no live API calls are made.
            </p>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-gray-400 uppercase tracking-wide border-b border-gray-100">
                  <th className="pl-3 pr-2 py-2 font-medium">Label</th>
                  <th className="pr-3 py-2 font-medium">Account</th>
                  <th className="pr-2 py-2 font-medium" colSpan={3}>Default</th>
                  <th className="pr-2 py-2 font-medium" colSpan={3}>Your config</th>
                </tr>
                <tr className="text-left text-gray-300 border-b border-gray-100">
                  <th className="pl-3" colSpan={2}></th>
                  <th className="pr-2 py-1 font-normal">Score</th>
                  <th className="pr-3 py-1 font-normal">Action</th>
                  <th className="pr-2 py-1 font-normal">OK?</th>
                  <th className="pr-2 py-1 font-normal">Score</th>
                  <th className="pr-3 py-1 font-normal">Action</th>
                  <th className="pr-3 py-1 font-normal">OK?</th>
                </tr>
              </thead>
              <tbody>
                {sorted.map(r => <AccountRow key={r.account_id} r={r} />)}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}
