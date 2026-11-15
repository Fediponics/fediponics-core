import { classifyMatch, MAX_MATCH_LENGTH, type DryRunScope } from '../../../shared/dry-run-filter.ts'
import { filterError, type DryRunFilterInput, type DryRunMode } from './dryRunFilter.ts'
import { Segmented } from './Segmented.tsx'

interface Props {
  mode: DryRunMode
  setMode: (v: DryRunMode) => void
  filter: DryRunFilterInput
  setFilter: (v: DryRunFilterInput) => void
  handlesInput: string
  setHandlesInput: (v: string) => void
  disabled: boolean
  // The scanner's configured time zone; signup days are read in it.
  timezone: string | null
  // This instance's host, so a remote handle in the match box is refused.
  host: string
}

const SCOPES: { value: DryRunScope; label: string }[] = [
  { value: 'recent', label: 'Newest 80' },
  { value: 'pending', label: 'Pending approval' },
  { value: 'unconfirmed', label: 'Unconfirmed email' },
  { value: 'flagged', label: 'Previously actioned' },
]

const MODES: { value: DryRunMode; label: string }[] = [
  { value: 'filters', label: 'Filter accounts' },
  { value: 'handles', label: 'Specific handles' },
]

const INPUT = 'text-sm border border-gray-200 rounded-lg px-2.5 py-1 bg-white focus:outline-none focus:ring-1 focus:ring-amber-400 disabled:opacity-50'
const LABEL = 'text-xs text-amber-700/80 font-medium'

// Advanced dry run options: which accounts to score, by filter or by handle.
export function DryRunAdvanced({ mode, setMode, filter, setFilter, handlesInput, setHandlesInput, disabled, timezone, host }: Props) {
  const match = classifyMatch(filter.match, host)
  const error = filterError(filter, host)

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-amber-100 bg-white/60 p-3">
      <Segmented label="Choose accounts by" options={MODES} value={mode} onChange={setMode} disabled={disabled} />
      {mode === 'filters' ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className={LABEL}>Accounts</span>
            <Segmented label="Accounts" options={SCOPES} value={filter.scope} onChange={(scope) => setFilter({ ...filter, scope })} disabled={disabled} />
          </div>
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="dry-run-match" className={LABEL}>Narrow to</label>
              <input
                id="dry-run-match"
                type="text"
                value={filter.match}
                onChange={(e) => setFilter({ ...filter, match: e.target.value })}
                placeholder="Username, email or IP/CIDR"
                maxLength={MAX_MATCH_LENGTH}
                disabled={disabled}
                className={`${INPUT} flex-1 min-w-[12rem]`}
              />
            </div>
            {match && match.kind !== 'ip' && (
              <span className="text-xs text-gray-500">
                Searching {match.kind === 'email' ? 'emails' : 'usernames'} that start with this.
                {match.kind === 'email' && ' Start with @ to search usernames instead.'}
              </span>
            )}
          </div>
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <label className={`flex items-center gap-1.5 ${LABEL}`}>
                Signed up
                <input
                  type="date"
                  aria-label="Signed up from"
                  value={filter.from}
                  max={filter.to || undefined}
                  onChange={(e) => setFilter({ ...filter, from: e.target.value })}
                  disabled={disabled}
                  className={INPUT}
                />
              </label>
              <label className={`flex items-center gap-1.5 ${LABEL}`}>
                to
                <input
                  type="date"
                  aria-label="Signed up to"
                  value={filter.to}
                  min={filter.from || undefined}
                  onChange={(e) => setFilter({ ...filter, to: e.target.value })}
                  disabled={disabled}
                  className={INPUT}
                />
              </label>
              {(filter.from || filter.to) && <span className="text-xs text-gray-500">Days in {timezone || 'UTC'}</span>}
            </div>
          </div>
          {error && <span role="alert" className="text-xs text-red-600">{error}</span>}
        </>
      ) : (
        <textarea
          aria-label="Handles"
          value={handlesInput}
          onChange={(e) => setHandlesInput(e.target.value)}
          placeholder="alice, bob, @charlie (comma- or space-separated; up to 20)"
          rows={2}
          className="w-full text-sm border border-gray-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-1 focus:ring-amber-400 resize-y"
          disabled={disabled}
        />
      )}
    </div>
  )
}
