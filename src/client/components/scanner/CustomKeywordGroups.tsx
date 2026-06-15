import { useState, useEffect, useRef } from 'react'
import type { CustomKeywordGroupConfig, CustomKeywordGroupTargets } from '../../../shared/scanner-defaults.ts'
import { Toggle, ScoreInput } from './ScoringPrimitives.tsx'

export const DEFAULT_TARGETS: CustomKeywordGroupTargets = { displayName: true, bio: true, posts: true }
const TARGET_LABELS: { key: keyof CustomKeywordGroupTargets; label: string }[] = [
  { key: 'displayName', label: 'Display name' },
  { key: 'bio', label: 'Bio' },
  { key: 'posts', label: 'Posts' },
]

export function TargetCheckboxes({ targets, onChange }: { targets: CustomKeywordGroupTargets; onChange: (t: CustomKeywordGroupTargets) => void }) {
  return (
    <div className="flex items-center gap-3">
      {TARGET_LABELS.map(({ key, label }) => (
        <label key={key} className="flex items-center gap-1.5 text-xs text-gray-500 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={targets[key]}
            onChange={() => onChange({ ...targets, [key]: !targets[key] })}
            className="rounded border-gray-300 text-indigo-500 focus:ring-indigo-500"
          />
          {label}
        </label>
      ))}
    </div>
  )
}

export function CustomGroupRow({
  group, onChange, onRemove,
}: {
  group: CustomKeywordGroupConfig
  onChange: (updated: CustomKeywordGroupConfig) => void
  onRemove: () => void
}) {
  const [rawText, setRawText] = useState(() => group.words.join('\n'))
  const rawTextRef = useRef(rawText)
  // eslint-disable-next-line react-hooks/refs
  rawTextRef.current = rawText

  useEffect(() => {
    const external = group.words.join('\n')
    const parsed = rawTextRef.current.split('\n').map((s) => s.trim()).filter(Boolean).join('\n')
    if (external !== parsed) setRawText(external)
  }, [group.words])

  const commitText = (text: string) => {
    const words = text.split('\n').map((s) => s.trim()).filter(Boolean)
    onChange({ ...group, words })
  }

  return (
    <div className="px-3 py-2.5 space-y-2">
      <div className="flex items-start gap-2.5">
        <Toggle on={group.enabled} onToggle={() => onChange({ ...group, enabled: !group.enabled })} />
        <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 sm:gap-4">
          <span className={`text-sm font-medium ${group.enabled ? 'text-gray-800' : 'text-gray-400'}`}>
            {group.label}
          </span>
          <div className="flex items-center gap-2 flex-shrink-0">
            {group.enabled && (
              <>
                <label className="text-xs text-gray-500">Score/match</label>
                <ScoreInput value={group.score} onChange={(v) => onChange({ ...group, score: v })} />
              </>
            )}
            <button onClick={onRemove} className="text-xs text-red-400 hover:text-red-600 ml-1" title="Remove group">✕</button>
          </div>
        </div>
      </div>
      {group.enabled && (
        <div className="ml-10 space-y-2">
          <TargetCheckboxes
            targets={group.targets ?? DEFAULT_TARGETS}
            onChange={(t) => onChange({ ...group, targets: t })}
          />
          <textarea
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            onBlur={(e) => commitText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Tab') { e.preventDefault(); commitText(e.currentTarget.value); e.currentTarget.blur() } }}
            rows={4}
            placeholder={`One word or phrase per line, e.g:\ncasino\nbuy now\nfree money`}
            spellCheck={false}
            className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y"
          />
        </div>
      )}
    </div>
  )
}

export function AddGroupForm({ onAdd }: { onAdd: (group: CustomKeywordGroupConfig) => void }) {
  const [open, setOpen] = useState(false)
  const [label, setLabel] = useState('')
  const [words, setWords] = useState('')
  const [targets, setTargets] = useState<CustomKeywordGroupTargets>(DEFAULT_TARGETS)

  const submit = () => {
    const trimmedWords = words.split('\n').map((s) => s.trim()).filter(Boolean)
    if (!label.trim() || !trimmedWords.length) return
    onAdd({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      label: label.trim(),
      enabled: true,
      score: 15,
      words: trimmedWords,
      targets,
    })
    setLabel(''); setWords(''); setTargets(DEFAULT_TARGETS); setOpen(false)
  }

  if (!open) {
    return (
      <div className="px-3 py-2">
        <button onClick={() => setOpen(true)} className="text-xs text-indigo-500 hover:text-indigo-700 font-medium">
          + Add group
        </button>
      </div>
    )
  }

  return (
    <div className="px-3 py-2.5 space-y-2 bg-indigo-50 rounded-b-lg">
      <p className="text-xs font-semibold text-indigo-600">New keyword group</p>
      <div>
        <label className="text-xs text-gray-500 block mb-1">Group name</label>
        <input
          type="text"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="e.g. Gambling terms"
          className="w-full px-2 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />
      </div>
      <div>
        <label className="text-xs text-gray-500 block mb-1">Match in</label>
        <TargetCheckboxes targets={targets} onChange={setTargets} />
      </div>
      <div>
        <label className="text-xs text-gray-500 block mb-1">Words / phrases (one per line)</label>
        <textarea
          value={words}
          onChange={(e) => setWords(e.target.value)}
          rows={4}
          placeholder={`casino\nbetting\nfree money`}
          spellCheck={false}
          className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y"
        />
      </div>
      <div className="flex gap-2">
        <button
          onClick={submit}
          disabled={!label.trim() || !words.trim()}
          className="px-3 py-1.5 bg-indigo-600 text-white text-xs rounded-lg hover:bg-indigo-700 disabled:opacity-50"
        >
          Add group
        </button>
        <button
          onClick={() => { setLabel(''); setWords(''); setOpen(false) }}
          className="px-3 py-1.5 border border-gray-200 text-xs rounded-lg text-gray-500 hover:bg-gray-50"
        >
          Cancel
        </button>
      </div>
    </div>
  )
}
