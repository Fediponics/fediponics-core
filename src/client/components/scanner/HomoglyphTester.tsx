import { useState } from 'react'
import { normalizeForMatching } from '../../../shared/scanner-text-normalize.ts'

export function HomoglyphDetails() {
  const [open, setOpen] = useState(false)
  return (
    <div className="mt-1">
      <button
        onClick={() => setOpen(o => !o)}
        className="text-xs text-indigo-500 hover:text-indigo-700 flex items-center gap-1"
      >
        <span>{open ? '▾' : '▸'}</span>
        <span>{open ? 'Hide details' : 'Show affected checks & tester'}</span>
      </button>
      {open && (
        <>
          <div className="text-xs text-gray-400">Applies across multiple other tests:</div>
          <ul className="text-xs text-gray-400 list-disc list-inside mt-1.5 space-y-0.5">
            <li>URL in display name</li>
            <li>Business entity in name</li>
            <li>Payment/fundraising links in profile fields</li>
            <li>Commercial platform links in profile fields</li>
            <li>Price/currency in profile</li>
            <li>Phone number in profile</li>
            <li>Commercial keyword lists</li>
            <li>Custom keyword groups</li>
            <li>Payment link in posts</li>
          </ul>
          <HomoglyphTester />
        </>
      )}
    </div>
  )
}

function HomoglyphTester() {
  const [input, setInput] = useState('')
  const [result, setResult] = useState<string | null>(null)

  const run = () => {
    const normalized = normalizeForMatching(input)
    setResult(normalized)
  }

  const changed = result !== null && result !== input.toLowerCase()

  return (
    <div className="mt-2.5">
      <div className="flex gap-2">
        <input
          type="text"
          value={input}
          onChange={(e) => { setInput(e.target.value); setResult(null) }}
          onKeyDown={(e) => { if (e.key === 'Enter') run() }}
          placeholder="Quick test: Paste text to normalize…"
          className="flex-1 px-2.5 py-1.5 text-xs border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 font-mono"
        />
        <button
          onClick={run}
          className="px-3 py-1.5 text-xs font-medium bg-indigo-600 text-white rounded-lg hover:bg-indigo-700"
        >
          Test
        </button>
      </div>
      {result !== null && (
        <div className="mt-1.5 px-2.5 py-1.5 bg-gray-50 border border-gray-200 rounded-lg">
          <span className="text-xs text-gray-500 mr-1.5">Normalized:</span>
          <span className={`text-xs font-mono ${changed ? 'text-amber-700' : 'text-gray-500'}`}>{result || <em>empty</em>}</span>
          {changed && <span className="text-xs text-amber-600 ml-2">(evasion detected)</span>}
          {!changed && result !== null && <span className="text-xs text-gray-400 ml-2">(no change)</span>}
        </div>
      )}
    </div>
  )
}
