import { useState } from 'react'
import { decorativeScriptStats, DECORATIVE_MIN_LETTERS } from '../../../shared/scanner-text-normalize.ts'
import type { DecorativeBand } from '../../../shared/scanner-defaults.ts'

// Mirror the scorer: require the minimum-letter gate, then pick the highest tier
// whose threshold the decorative percentage meets.
function tierFor(pct: number, total: number, bands: DecorativeBand[]): DecorativeBand | null {
  if (total < DECORATIVE_MIN_LETTERS) return null
  // Match buildScoringOptions: threshold desc, then score desc so a duplicate %
  // resolves to the higher score.
  return [...bands].sort((a, b) => b.threshold - a.threshold || b.score - a.score).find((b) => pct >= b.threshold) ?? null
}

export function DecorativeDetails({ bands }: { bands: DecorativeBand[] }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="mt-1">
      <button
        onClick={() => setOpen(o => !o)}
        className="text-xs text-indigo-500 hover:text-indigo-700 flex items-center gap-1"
      >
        <span>{open ? '▾' : '▸'}</span>
        <span>{open ? 'Hide details' : 'Show what counts & tester'}</span>
      </button>
      {open && (
        <>
          <div className="text-xs text-gray-400">Counts these as decorative letters:</div>
          <ul className="text-xs text-gray-400 list-disc list-inside mt-1.5 space-y-0.5">
            <li>Math alphanumerics (𝓯𝓪𝓷𝓬𝔂, 𝕗𝕒𝕟𝕔𝕪, 𝗳𝗮𝗻𝗰𝘆)</li>
            <li>Fullwidth (ｆａｎｃｙ)</li>
            <li>Circled / parenthesized (Ⓕⓐⓝⓒⓨ)</li>
            <li>Small caps (ꜰᴀɴᴄʏ)</li>
            <li>Canadian-syllabics faux-Latin (ᖴᗩᑎᑕƳ)</li>
          </ul>
          <div className="text-xs text-gray-400 mt-1.5">
            Native non-Latin scripts (Cyrillic, Greek, CJK…), accents, and flag emoji do not count.
            Needs {DECORATIVE_MIN_LETTERS}+ letters; the highest matching tier above wins.
          </div>
          <DecorativeTester bands={bands} />
        </>
      )}
    </div>
  )
}

function DecorativeTester({ bands }: { bands: DecorativeBand[] }) {
  const [input, setInput] = useState('')
  const [result, setResult] = useState<ReturnType<typeof decorativeScriptStats> | null>(null)

  const run = () => setResult(decorativeScriptStats(input))

  const pct = result !== null ? Math.round(result.ratio * 100) : 0
  const tier = result !== null ? tierFor(pct, result.total, bands) : null
  const belowMin = result !== null && result.total < DECORATIVE_MIN_LETTERS

  return (
    <div className="mt-2.5">
      <div className="flex gap-2">
        <input
          type="text"
          value={input}
          onChange={(e) => { setInput(e.target.value); setResult(null) }}
          onKeyDown={(e) => { if (e.key === 'Enter') run() }}
          placeholder="Quick test: Paste a name or bio…"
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
          <span className="text-xs text-gray-500 mr-1.5">Decorative:</span>
          <span className={`text-xs font-mono ${tier ? 'text-amber-700' : 'text-gray-500'}`}>
            {pct}% ({result.decorative}/{result.total} letters)
          </span>
          {tier && <span className="text-xs text-amber-600 ml-2">tier {tier.threshold}%+ (+{tier.score})</span>}
          {!tier && belowMin && <span className="text-xs text-gray-400 ml-2">(too few letters to score)</span>}
          {!tier && !belowMin && <span className="text-xs text-gray-400 ml-2">(no tier: below the lowest threshold)</span>}
          {result.samples.length > 0 && (
            <span className="text-xs text-gray-400 ml-2 font-mono">e.g. {result.samples.join('')}</span>
          )}
        </div>
      )}
    </div>
  )
}
