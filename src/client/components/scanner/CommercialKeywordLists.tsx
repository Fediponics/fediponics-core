import { useState, useEffect, useRef } from 'react'
import { DEFAULT_COMMERCIAL_KEYWORD_LISTS } from '../../../shared/scanner-defaults.ts'
import type { CommercialKeywordListConfig } from '../../../shared/scanner-defaults.ts'
import { Toggle, ScoreInput } from './ScoringPrimitives.tsx'
import { LockableSection } from './LockableSection.tsx'

export function KeywordListRow({
  list, onChange, onRemove, locked,
}: {
  list: CommercialKeywordListConfig
  onChange: (updated: CommercialKeywordListConfig) => void
  onRemove: () => void
  // Built-in list (en/vi/ru): locks only the custom-word override, toggle
  // stays editable. Non-built-in: locks the whole row (defensive; the
  // server already drops these entirely rather than sending them locked).
  locked?: boolean
}) {
  const defaultDef = DEFAULT_COMMERCIAL_KEYWORD_LISTS.find((l) => l.code === list.code)
  const isBuiltIn = defaultDef !== undefined
  const isCustomWords = list.custom !== null
  const defaultWords = defaultDef?.words ?? []
  const customWordsLocked = !!locked && isBuiltIn
  const wholeRowLocked = !!locked && !isBuiltIn

  const [rawText, setRawText] = useState(() => (list.custom ?? []).join('\n'))
  const rawTextRef = useRef(rawText)
  // eslint-disable-next-line react-hooks/refs
  rawTextRef.current = rawText

  useEffect(() => {
    const external = (list.custom ?? []).join('\n')
    const parsed = rawTextRef.current.split('\n').map((s) => s.trim()).filter(Boolean).join('\n')
    if (external !== parsed) setRawText(external)
  }, [list.custom])

  const commitText = (text: string) => {
    const words = text.split('\n').map((s) => s.trim()).filter(Boolean)
    onChange({ ...list, custom: words })
  }

  return (
    <LockableSection locked={wholeRowLocked}>
      <div className="px-3 py-2.5 space-y-2">
        <div className="flex items-start gap-2.5">
          <Toggle on={list.enabled} onToggle={() => onChange({ ...list, enabled: !list.enabled })} />
          <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 sm:gap-4">
            <div className="min-w-0">
              <span className={`text-sm font-medium ${list.enabled ? 'text-gray-800' : 'text-gray-400'}`}>
                {list.label} commercial keywords
              </span>
              {!isBuiltIn && (
                <span className="ml-2 text-xs text-indigo-500 font-medium">custom</span>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {list.enabled && (
                <>
                  <span className="text-xs text-gray-500 whitespace-nowrap">Points per match</span>
                  <span title="Raise the account's spam score by this much for each match (1–100)." className="flex">
                    <ScoreInput value={list.score} aria-label="Points added per match" onChange={(v) => onChange({ ...list, score: v })} />
                  </span>
                </>
              )}
              {!isBuiltIn && (
                <button
                  onClick={onRemove}
                  className="text-xs text-red-400 hover:text-red-600 ml-1"
                  title="Remove this list"
                >
                  ✕
                </button>
              )}
            </div>
          </div>
        </div>

        {list.enabled && (
          <div className="space-y-2 pl-10">
            {isBuiltIn ? (
              // One LockableSection for toggle+textarea (two would double-render the lock note).
              <LockableSection locked={customWordsLocked}>
                <div className="space-y-2">
                  <div className="flex items-center gap-3">
                    <Toggle
                      size="sm"
                      on={isCustomWords}
                      onToggle={() => {
                        if (!isCustomWords) onChange({ ...list, custom: [...defaultWords] })
                        else onChange({ ...list, custom: null })
                      }}
                    />
                    <span className="text-xs text-gray-500">
                      {isCustomWords ? 'Custom word list' : `Default list (${defaultWords.length} patterns)`}
                    </span>
                    {isCustomWords && (
                      <button
                        onClick={() => onChange({ ...list, custom: null })}
                        className="text-xs text-indigo-500 hover:text-indigo-700"
                      >
                        Reset to default
                      </button>
                    )}
                  </div>
                  {isCustomWords && (
                    <textarea
                      value={rawText}
                      onChange={(e) => { setRawText(e.target.value); commitText(e.target.value) }}
                      onKeyDown={(e) => { if (e.key === 'Tab') { e.preventDefault(); e.currentTarget.blur() } }}
                      rows={4}
                      placeholder={`One word or regex pattern per line, e.g:\nshop\nbuy\ndiscount`}
                      spellCheck={false}
                      className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y"
                    />
                  )}
                </div>
              </LockableSection>
            ) : (
              // Non-built-in: already covered by the outer wholeRowLocked fieldset.
              <textarea
                value={rawText}
                onChange={(e) => { setRawText(e.target.value); commitText(e.target.value) }}
                onKeyDown={(e) => { if (e.key === 'Tab') { e.preventDefault(); e.currentTarget.blur() } }}
                rows={4}
                placeholder={`One word or regex pattern per line, e.g:\nshop\nbuy\ndiscount`}
                spellCheck={false}
                className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y"
              />
            )}
            {!isCustomWords && isBuiltIn && (
              <p className="text-xs text-gray-400 font-mono truncate">
                {defaultWords.slice(0, 8).join(', ')}{defaultWords.length > 8 ? `, +${defaultWords.length - 8} more` : ''}
              </p>
            )}
          </div>
        )}
      </div>
    </LockableSection>
  )
}

export function AddLanguageForm({ onAdd }: { onAdd: (list: CommercialKeywordListConfig) => void }) {
  const [open, setOpen] = useState(false)
  const [label, setLabel] = useState('')
  const [code, setCode] = useState('')
  const [words, setWords] = useState('')

  const submit = () => {
    const trimmedWords = words.split('\n').map((s) => s.trim()).filter(Boolean)
    if (!label.trim() || !trimmedWords.length) return
    onAdd({
      code: code.trim() || label.trim().toLowerCase().replace(/\s+/g, '-'),
      label: label.trim(),
      enabled: true,
      score: 12,
      custom: trimmedWords,
    })
    setLabel(''); setCode(''); setWords(''); setOpen(false)
  }

  if (!open) {
    return (
      <div className="px-3 py-2">
        <button
          onClick={() => setOpen(true)}
          className="text-xs text-indigo-500 hover:text-indigo-700 font-medium"
        >
          + Add language
        </button>
      </div>
    )
  }

  return (
    <div className="px-3 py-2.5 space-y-2 bg-indigo-50 rounded-b-lg">
      <p className="text-xs font-semibold text-indigo-600">New language keyword list</p>
      <div className="flex gap-2">
        <div className="flex-1">
          <label className="text-xs text-gray-500 block mb-1">Language name</label>
          <input
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="e.g. Spanish"
            className="w-full px-2 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
        </div>
        <div className="w-24">
          <label className="text-xs text-gray-500 block mb-1">Code (optional)</label>
          <input
            type="text"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="e.g. es"
            className="w-full px-2 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
        </div>
      </div>
      <div>
        <label className="text-xs text-gray-500 block mb-1">Words / patterns (one per line)</label>
        <textarea
          value={words}
          onChange={(e) => setWords(e.target.value)}
          rows={4}
          placeholder="comprar&#10;venta&#10;descuento"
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
          Add list
        </button>
        <button
          onClick={() => { setLabel(''); setCode(''); setWords(''); setOpen(false) }}
          className="px-3 py-1.5 border border-gray-200 text-xs rounded-lg text-gray-500 hover:bg-gray-50"
        >
          Cancel
        </button>
      </div>
    </div>
  )
}
