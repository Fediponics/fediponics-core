import { ScoreInput, Toggle } from './ScoringPrimitives.tsx'
import {
  USERNAME_TEMPLATE_PREFIX_MATCH, USERNAME_TEMPLATE_MIN_TAIL_MIN, USERNAME_TEMPLATE_MIN_TAIL_MAX,
  USERNAME_TEMPLATE_MAX_PREFIX_MIN, USERNAME_TEMPLATE_MAX_PREFIX_MAX,
} from '../../../shared/scanner-signal-configs.ts'
import type { UsernameTemplatePrefixMatch, UsernameTemplateSignalCheck } from '../../../shared/scanner-signal-configs.ts'

const PREFIX_MATCH_LABELS: Record<UsernameTemplatePrefixMatch, { label: string; help: string }> = {
  length: { label: 'Same length', help: 'bp7788a59e… and ms39d1c825… group together, so changing the prefix letters doesn\'t escape. Digit tails always need the same prefix.' },
  exact: { label: 'Exact', help: 'Only identical prefixes group together. Fewer matches on servers with many similar real names.' },
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(v)))

export function UsernameTemplateOptions({ check, onChange }: {
  check: UsernameTemplateSignalCheck
  onChange: (check: UsernameTemplateSignalCheck) => void
}) {
  const noTails = !check.hexTails && !check.digitTails

  return (
    <div className="pl-[46px] pr-3 py-2 border-t border-gray-100 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-xs text-gray-500 font-medium">Minimum tail length:</label>
        <ScoreInput
          value={check.minTailLength}
          onChange={(v) => onChange({ ...check, minTailLength: clamp(v, USERNAME_TEMPLATE_MIN_TAIL_MIN, USERNAME_TEMPLATE_MIN_TAIL_MAX) })}
          min={USERNAME_TEMPLATE_MIN_TAIL_MIN} max={USERNAME_TEMPLATE_MIN_TAIL_MAX}
          aria-label="Minimum random tail length"
        />
        <span className="text-xs text-gray-500">
          characters ({USERNAME_TEMPLATE_MIN_TAIL_MIN}–{USERNAME_TEMPLATE_MIN_TAIL_MAX}). Shorter random tails are skipped.
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-xs text-gray-500 font-medium">Maximum prefix length:</label>
        <ScoreInput
          value={check.maxPrefixLength}
          onChange={(v) => onChange({ ...check, maxPrefixLength: clamp(v, USERNAME_TEMPLATE_MAX_PREFIX_MIN, USERNAME_TEMPLATE_MAX_PREFIX_MAX) })}
          min={USERNAME_TEMPLATE_MAX_PREFIX_MIN} max={USERNAME_TEMPLATE_MAX_PREFIX_MAX}
          aria-label="Maximum prefix length"
        />
        <span className="text-xs text-gray-500">
          characters ({USERNAME_TEMPLATE_MAX_PREFIX_MIN}–{USERNAME_TEMPLATE_MAX_PREFIX_MAX}) before the random tail. 0 = only bare random names.
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-gray-500 font-medium">Prefixes match by:</span>
        <div className="flex rounded-lg border border-gray-200 overflow-hidden text-xs" role="group" aria-label="Username template prefix matching">
          {USERNAME_TEMPLATE_PREFIX_MATCH.map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={check.prefixMatch === m}
              onClick={() => onChange({ ...check, prefixMatch: m })}
              className={`px-2.5 py-1 font-medium transition-colors ${
                check.prefixMatch === m ? 'bg-indigo-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'
              }`}
            >
              {PREFIX_MATCH_LABELS[m].label}
            </button>
          ))}
        </div>
        <span className="text-xs text-gray-500">{(PREFIX_MATCH_LABELS[check.prefixMatch] ?? PREFIX_MATCH_LABELS.length).help}</span>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="text-xs text-gray-500 font-medium">Tails that count:</span>
        <span className="flex items-center gap-1.5 text-xs text-gray-600">
          <Toggle size="sm" on={check.hexTails} onToggle={() => onChange({ ...check, hexTails: !check.hexTails })} aria-label="Count hex tails" />
          Hex (e.g. 7788a59ecb77be6d)
        </span>
        <span className="flex items-center gap-1.5 text-xs text-gray-600">
          <Toggle size="sm" on={check.digitTails} onToggle={() => onChange({ ...check, digitTails: !check.digitTails })} aria-label="Count digit tails" />
          Digits only (e.g. 20481937)
        </span>
        {noTails && <span className="text-xs text-amber-700">No tail kind selected, so this signal never fires.</span>}
      </div>
    </div>
  )
}
