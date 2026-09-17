import { useState } from 'react'
import { MAX_MX_PROVIDER_ENTRIES, type MxProviderEntry } from '../../../shared/scanner-defaults.ts'
import { Toggle, ScoreInput, Highlight, RemoveRowButton } from './ScoringPrimitives.tsx'

// Module-level id source (not a ref) so rows keep a stable React key across
// add/remove even though entries themselves carry no id — same rationale as
// DecorativeBands.tsx/UnconfirmedEmailBands.tsx.
let nextRowId = 0

function ProviderRow({ entry, onChange, onRemove, duplicate }: {
  entry: MxProviderEntry
  onChange: (patch: Partial<MxProviderEntry>) => void
  onRemove: () => void
  duplicate: boolean
}) {
  return (
    <div className={duplicate ? 'rounded-lg border border-amber-200 bg-amber-50 px-2 py-1.5' : undefined}>
      <div className="flex items-center gap-2 flex-wrap">
        <input
          type="text"
          aria-label="MX exchange host"
          value={entry.host}
          onChange={(e) => onChange({ host: e.target.value })}
          placeholder="mailgun.org"
          spellCheck={false}
          className="w-56 px-2 py-1 border border-gray-200 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />
        <span className="text-xs text-gray-400">score</span>
        <ScoreInput value={entry.score} onChange={(v) => onChange({ score: v })} />
        <RemoveRowButton onClick={onRemove} />
      </div>
      {duplicate && (
        <p className="text-xs text-amber-700 mt-1" title="Two entries can't share the same host: only the highest score will be kept on save.">
          ⚠ another entry uses this host: only one will be kept on save
        </p>
      )}
    </div>
  )
}

export function MxProviderListRow({
  label, desc, filterText,
  enabled, onToggle,
  entries, onChange,
}: {
  label: string; desc: string; filterText?: string
  enabled: boolean; onToggle: () => void
  entries: MxProviderEntry[]; onChange: (entries: MxProviderEntry[]) => void
}) {
  // rowIds mirrors entries 1:1 by position; regenerated when entries is replaced
  // wholesale from outside (e.g. loading a saved config). See DecorativeBands.
  const [rowIds, setRowIds] = useState<number[]>(() => entries.map(() => nextRowId++))
  const effectiveRowIds = rowIds.length === entries.length ? rowIds : entries.map(() => nextRowId++)
  if (effectiveRowIds !== rowIds) setRowIds(effectiveRowIds)

  const updateEntry = (i: number, patch: Partial<MxProviderEntry>) => {
    const next = [...entries]
    next[i] = { ...next[i], ...patch }
    onChange(next)
  }
  const addEntry = () => {
    setRowIds([...effectiveRowIds, nextRowId++])
    onChange([...entries, { host: '', score: 20 }])
  }
  const removeEntry = (i: number) => {
    setRowIds(effectiveRowIds.filter((_, j) => j !== i))
    onChange(entries.filter((_, j) => j !== i))
  }

  // A host used by more than one entry is ambiguous (dedup on save keeps just one),
  // so flag every row that shares its (trimmed, lowercased) host with another.
  const hostCounts = new Map<string, number>()
  for (const e of entries) {
    const key = e.host.trim().toLowerCase()
    if (!key) continue
    hostCounts.set(key, (hostCounts.get(key) ?? 0) + 1)
  }

  return (
    <div className="px-3 py-2.5">
      <div className="flex items-start gap-2.5">
        <Toggle on={enabled} onToggle={onToggle} />
        <div className="flex-1 min-w-0">
          <span className={`text-sm font-medium ${enabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={label} filter={filterText} /></span>
          <span className="text-xs text-gray-400 ml-2"><Highlight text={desc} filter={filterText} /></span>
          {enabled && (
            <div className="mt-2 space-y-1.5">
              {entries.length === 0 && (
                <p className="text-xs text-gray-400">No providers yet. Add an MX exchange hostname below, e.g. mailgun.org.</p>
              )}
              {entries.map((entry, i) => (
                <ProviderRow
                  key={effectiveRowIds[i]}
                  entry={entry}
                  onChange={(patch) => updateEntry(i, patch)}
                  onRemove={() => removeEntry(i)}
                  duplicate={(hostCounts.get(entry.host.trim().toLowerCase()) ?? 0) > 1}
                />
              ))}
              {entries.length < MAX_MX_PROVIDER_ENTRIES ? (
                <button
                  type="button"
                  onClick={addEntry}
                  className="text-xs text-indigo-500 hover:text-indigo-700"
                >+ Add provider</button>
              ) : (
                <span className="text-xs text-gray-400">Max {MAX_MX_PROVIDER_ENTRIES} providers</span>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
