import { ScoreInput } from './ScoringPrimitives.tsx'
import {
  SIMILAR_USERNAME_STRICTNESS, SIMILAR_USERNAME_MIN_LENGTH_MIN, SIMILAR_USERNAME_MIN_LENGTH_MAX,
} from '../../../shared/scanner-signal-configs.ts'
import type { SimilarUsernameSignalCheck, SimilarUsernameStrictness } from '../../../shared/scanner-signal-configs.ts'

const STRICTNESS_LABELS: Record<SimilarUsernameStrictness, { label: string; help: string }> = {
  strict: { label: 'Strict', help: 'At most 1 typo apart, whatever the length.' },
  normal: { label: 'Normal', help: '1 typo apart, or 2 for names of 10+ letters.' },
  loose: { label: 'Loose', help: '2 typos apart, or 3 for names of 12+ letters. Catches more variants, and more real names.' },
}

export function SimilarUsernameOptions({ check, onChange }: {
  check: SimilarUsernameSignalCheck
  onChange: (check: SimilarUsernameSignalCheck) => void
}) {
  const setMinLength = (v: number) => onChange({
    ...check,
    minLength: Math.min(SIMILAR_USERNAME_MIN_LENGTH_MAX, Math.max(SIMILAR_USERNAME_MIN_LENGTH_MIN, Math.round(v))),
  })

  return (
    <div className="pl-[46px] pr-3 py-2 border-t border-gray-100 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-xs text-gray-500 font-medium">Minimum length:</label>
        <ScoreInput
          value={check.minLength} onChange={setMinLength}
          min={SIMILAR_USERNAME_MIN_LENGTH_MIN} max={SIMILAR_USERNAME_MIN_LENGTH_MAX}
          aria-label="Minimum username length"
        />
        <span className="text-xs text-gray-500">
          letters ({SIMILAR_USERNAME_MIN_LENGTH_MIN}–{SIMILAR_USERNAME_MIN_LENGTH_MAX}). Shorter names, not counting digits and underscores, are skipped.
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-gray-500 font-medium">Strictness:</span>
        <div className="flex rounded-lg border border-gray-200 overflow-hidden text-xs" role="group" aria-label="Similar username strictness">
          {SIMILAR_USERNAME_STRICTNESS.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={check.strictness === s}
              onClick={() => onChange({ ...check, strictness: s })}
              className={`px-2.5 py-1 font-medium transition-colors ${
                check.strictness === s ? 'bg-indigo-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'
              }`}
            >
              {STRICTNESS_LABELS[s].label}
            </button>
          ))}
        </div>
        <span className="text-xs text-gray-500">{(STRICTNESS_LABELS[check.strictness] ?? STRICTNESS_LABELS.normal).help}</span>
      </div>
    </div>
  )
}
