import { useState, useEffect, useRef, useMemo } from 'react'
import type { CustomKeywordGroupConfig, CustomKeywordGroupTargets } from '../../../shared/scanner-defaults.ts'
import { CUSTOM_GROUP_SCORE_MIN } from '../../../shared/scanner-defaults.ts'
import { validateRegexGroup, compileRegexGroup, checkBreadth, resolveBreadthFields, BENIGN_SAMPLES_BY_FIELD, MAX_REGEX_LINES } from '../../../shared/scanner-regex.ts'
import { Toggle, SignedScoreControl } from './ScoringPrimitives.tsx'

// Fallback for legacy groups saved before a field existed; mirrors the server's
// `group.targets ?? {...}` fallback, so username/email stay off unless re-saved.
export const DEFAULT_TARGETS: CustomKeywordGroupTargets = { displayName: true, bio: true, posts: true }
// Initial targets for a brand-new group: scan every field, including username/email/reason/fields.
export const NEW_GROUP_TARGETS: CustomKeywordGroupTargets = {
  displayName: true, bio: true, posts: true, username: true, email: true, inviteRequest: true, fields: true,
}
const TARGET_LABELS: { key: keyof CustomKeywordGroupTargets; label: string }[] = [
  { key: 'displayName', label: 'Display name' },
  { key: 'bio', label: 'Bio' },
  { key: 'posts', label: 'Posts' },
  { key: 'username', label: 'Username' },
  { key: 'email', label: 'Email' },
  { key: 'inviteRequest', label: 'Reason to join' },
  { key: 'fields', label: 'Profile fields' },
]
const TARGET_LABEL_MAP: Record<keyof CustomKeywordGroupTargets, string> =
  Object.fromEntries(TARGET_LABELS.map(({ key, label }) => [key, label])) as Record<keyof CustomKeywordGroupTargets, string>

// A field-target pill: a real (visually-hidden) checkbox driving a styled
// label, so click/keyboard/`role=checkbox` semantics stay native while the
// visible control reads as a chip rather than a browser checkbox. The input
// is an `opacity-0` overlay sized to the whole chip (not `sr-only`'s 1px
// clip) so its real click target covers the visible control exactly —
// `sr-only` collapses the input to ~1px, so a real click (Playwright's
// `.check()`, which targets the input itself) lands on the decorative span
// instead and never reaches the input at all.
function TargetChip({ checked, onChange, title, children }: { checked: boolean; onChange: () => void; title?: string; children: React.ReactNode }) {
  return (
    <label title={title} className="relative inline-flex items-center cursor-pointer select-none">
      <input type="checkbox" checked={checked} onChange={onChange} className="peer absolute inset-0 z-10 opacity-0 cursor-pointer" />
      <span
        className={`inline-flex items-center gap-1 pl-1.5 pr-2.5 py-1 rounded-full text-xs border transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-indigo-500 peer-focus-visible:ring-offset-1 ${
          checked
            ? 'bg-indigo-50 border-indigo-200 text-indigo-700'
            : 'bg-white border-gray-200 text-gray-400 hover:border-gray-300 hover:text-gray-500'
        }`}
      >
        <svg
          viewBox="0 0 20 20"
          fill="currentColor"
          className={`w-3.5 h-3.5 shrink-0 transition-opacity ${checked ? 'opacity-100' : 'opacity-0'}`}
        >
          <path fillRule="evenodd" clipRule="evenodd" d="M16.704 5.29a1 1 0 0 1 0 1.415l-7.5 7.5a1 1 0 0 1-1.415 0l-3.5-3.5a1 1 0 1 1 1.415-1.415L8.5 12.086l6.79-6.79a1 1 0 0 1 1.414-.006Z" />
        </svg>
        {children}
      </span>
    </label>
  )
}

export function TargetCheckboxes({ targets, onChange }: { targets: CustomKeywordGroupTargets; onChange: (t: CustomKeywordGroupTargets) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {TARGET_LABELS.map(({ key, label }) => (
        <TargetChip key={key} checked={!!targets[key]} onChange={() => onChange({ ...targets, [key]: !targets[key] })}>
          {label}
        </TargetChip>
      ))}
    </div>
  )
}

// Not a field target, so it deliberately doesn't share TargetChip's pill
// look: a plain switch reads as a matching *rule* rather than another
// scannable-field option in the row.
export function WordBoundaryCheckbox({ wordBoundary, onChange }: { wordBoundary: boolean; onChange: (v: boolean) => void }) {
  return (
    <label
      title='When off, "cat" also matches inside words like "concatenate" (more coverage, but noisier)'
      className="inline-flex items-center gap-1.5 text-xs text-gray-500 cursor-pointer select-none"
    >
      <span className="relative inline-flex h-4 w-7 shrink-0">
        <input
          type="checkbox"
          checked={wordBoundary}
          onChange={() => onChange(!wordBoundary)}
          className="peer absolute inset-0 z-10 opacity-0 cursor-pointer"
        />
        <span className={`absolute inset-0 rounded-full transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-indigo-500 peer-focus-visible:ring-offset-1 ${wordBoundary ? 'bg-indigo-400' : 'bg-gray-200'}`}>
          <span className={`absolute top-0.5 left-0.5 h-3 w-3 rounded-full bg-white shadow transition-transform ${wordBoundary ? 'translate-x-3.5' : 'translate-x-0'}`} />
        </span>
      </span>
      Whole words only
    </label>
  )
}

// Styled amber/red rather than TargetChip's or WordBoundaryCheckbox's indigo
// so the one control that changes how the whole textarea is interpreted
// reads as categorically different from (and riskier than) the matching
// options next to it.
export function RegexModeToggle({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer select-none shrink-0">
      <span className="relative inline-flex h-4 w-7 shrink-0">
        <input type="checkbox" checked={on} onChange={onToggle} className="peer absolute inset-0 z-10 opacity-0 cursor-pointer" />
        <span className={`absolute inset-0 rounded-full transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-amber-500 peer-focus-visible:ring-offset-1 ${on ? 'bg-amber-500' : 'bg-gray-200'}`}>
          <span className={`absolute top-0.5 left-0.5 h-3 w-3 rounded-full bg-white shadow transition-transform ${on ? 'translate-x-3.5' : 'translate-x-0'}`} />
        </span>
      </span>
      <span className={on ? 'text-amber-700 font-semibold' : 'text-gray-500'}>Use regex</span>
    </label>
  )
}

function WarningTriangleIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" fill="currentColor" className={className}>
      <path fillRule="evenodd" clipRule="evenodd" d="M8.257 3.099c.765-1.36 2.72-1.36 3.486 0l6.28 11.18c.75 1.334-.213 2.987-1.743 2.987H3.72c-1.53 0-2.492-1.653-1.743-2.987l6.28-11.18ZM11 14a1 1 0 1 1-2 0 1 1 0 0 1 2 0Zm-.25-6.75a.75.75 0 0 0-1.5 0v3.5a.75.75 0 0 0 1.5 0v-3.5Z" />
    </svg>
  )
}

function RegexWarningBanner() {
  return (
    <div className="flex items-start gap-2 px-2.5 py-2 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">
      <WarningTriangleIcon className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />
      <div>
        <p className="font-semibold">Regex mode: each line is now a pattern, not literal text</p>
        <p className="mt-0.5">
          Special characters (<code className="font-mono">. * + ? ( ) [ ] ^ $</code>) now have regex meaning,
          and a pattern that&apos;s too broad can silence or freeze real accounts; test it below before saving.
          Patterns run on a linear-time engine (RE2) that can&apos;t hang no matter what you write, but it
          doesn&apos;t support backreferences or lookahead/lookbehind; see the{' '}
          <a
            href="https://github.com/google/re2/wiki/Syntax"
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-dotted underline-offset-2 hover:text-amber-950"
          >
            RE2 syntax reference
          </a>.
        </p>
      </div>
    </div>
  )
}

// Highlights matchAll() results over the sample text the group's regex was
// tested against. Assumes matches are in order and non-overlapping (true for
// both native and RE2 matchAll), so a single left-to-right pass suffices.
function RegexMatchHighlight({ text, matches }: { text: string; matches: RegExpMatchArray[] }) {
  const parts: React.ReactNode[] = []
  let last = 0
  matches.forEach((m, i) => {
    const start = m.index ?? 0
    const end = start + (m[0]?.length ?? 0)
    if (start < last || end <= start) return
    if (start > last) parts.push(text.slice(last, start))
    parts.push(<mark key={i} className="bg-amber-200 text-inherit rounded-sm px-0.5">{text.slice(start, end)}</mark>)
    last = end
  })
  if (last < text.length) parts.push(text.slice(last))
  return <>{parts}</>
}

// Lists the exact example text the breadth check runs against, grouped by
// field, so "matched 1 of 6" isn't a black box: the admin can see (and
// judge for themselves) what "ordinary, non-spam" meant in that count.
function SampleTextsModal({ fields, fieldsAreFallback, onClose }: {
  fields: (keyof CustomKeywordGroupTargets)[]
  fieldsAreFallback: boolean
  onClose: () => void
}) {
  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onEsc)
    return () => window.removeEventListener('keydown', onEsc)
  }, [onClose])

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="sample-texts-modal-title"
        className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[85vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 pt-5 pb-3 border-b border-gray-100">
          <h2 id="sample-texts-modal-title" className="text-base font-semibold text-gray-900">Sample examples used for this check</h2>
          <p className="text-xs text-gray-500 mt-1">
            Every regex-mode pattern is tested against these short, ordinary, non-spam examples: ordinary
            enough that a well-targeted pattern shouldn&apos;t match any of them.
            {fieldsAreFallback && ' No field is checked above, so these are the scanner’s own fallback fields.'}
          </p>
        </div>
        <div className="px-5 py-4 space-y-4">
          {fields.map((field) => (
            <div key={field}>
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1.5">{TARGET_LABEL_MAP[field]}</p>
              <ul className="space-y-1">
                {BENIGN_SAMPLES_BY_FIELD[field].map((sample) => (
                  <li key={sample} className="font-mono text-xs bg-gray-50 border border-gray-100 rounded-md px-2.5 py-1.5">
                    {sample}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="px-5 py-3 border-t border-gray-100 flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-2 text-sm rounded-lg bg-gray-100 text-gray-700 hover:bg-gray-200 font-medium"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  )
}

// Everything a regex-mode group needs beyond the toggle itself: per-line
// syntax errors, an always-on breadth check against a few ordinary bios (so
// "this matches almost everything" surfaces without the admin having to
// think to test for it), and an optional tester against their own text.
function RegexSafetyPanel({ words, targets }: { words: string[]; targets: CustomKeywordGroupTargets }) {
  const validation = useMemo(() => validateRegexGroup(words), [words])
  const { lineIssues, tooManyLines, programTooLarge } = validation
  const pattern = useMemo(
    () => (tooManyLines || lineIssues.length || programTooLarge ? null : compileRegexGroup(words)),
    [words, tooManyLines, lineIssues, programTooLarge],
  )
  const breadth = useMemo(() => (pattern ? checkBreadth(pattern, targets) : null), [pattern, targets])
  const { fields: sampleFields, fieldsAreFallback } = useMemo(() => resolveBreadthFields(targets), [targets])
  const [testerOpen, setTesterOpen] = useState(false)
  const [samplesOpen, setSamplesOpen] = useState(false)
  const [sample, setSample] = useState('')
  const matches = useMemo(
    () => (pattern && sample ? [...pattern.matchAll(sample)] : []),
    [pattern, sample],
  )

  return (
    <div className="space-y-1.5">
      {tooManyLines && (
        <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-2.5 py-1.5">
          {words.length} patterns, over the limit of {MAX_REGEX_LINES}. Remove some before saving.
        </p>
      )}
      {!tooManyLines && lineIssues.length > 0 && (
        <ul className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-2.5 py-1.5 space-y-0.5">
          {lineIssues.map((iss) => (
            <li key={iss.line}><span className="font-medium">Line {iss.line + 1}:</span> {iss.message}</li>
          ))}
        </ul>
      )}
      {!tooManyLines && lineIssues.length === 0 && programTooLarge && (
        <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-2.5 py-1.5">
          These patterns combined are too complex to run safely. Simplify or remove some before saving.
        </p>
      )}
      {breadth && breadth.fieldsAreFallback && (
        <p className="text-xs text-gray-500">
          No field above is checked, so this group falls back to scanning{' '}
          {breadth.fields.map((f) => TARGET_LABEL_MAP[f]).join(', ')} (the same default the scanner itself uses)
          rather than matching nothing.{' '}
          <button
            type="button"
            onClick={() => setSamplesOpen(true)}
            className="underline decoration-dotted underline-offset-2 hover:text-gray-700"
          >
            View examples
          </button>
        </p>
      )}
      {breadth && breadth.matchedCount > 0 && (
        <div className="flex items-start gap-2 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
          <WarningTriangleIcon className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-500" />
          <p>
            <span className="font-medium">This might be too broad: </span>
            it matched {breadth.matchedCount} of {breadth.total} ordinary, non-spam examples in{' '}
            {breadth.fields.map((f) => TARGET_LABEL_MAP[f]).join(', ')} (e.g. {TARGET_LABEL_MAP[breadth.matches[0].field]}{' '}
            &quot;{breadth.matches[0].sample}&quot;); it could flag legitimate accounts.{' '}
            <button
              type="button"
              onClick={() => setSamplesOpen(true)}
              className="underline decoration-dotted underline-offset-2 hover:text-amber-950"
            >
              View examples
            </button>
          </p>
        </div>
      )}
      {samplesOpen && (
        <SampleTextsModal fields={sampleFields} fieldsAreFallback={fieldsAreFallback} onClose={() => setSamplesOpen(false)} />
      )}
      <div>
        <button
          type="button"
          onClick={() => setTesterOpen((o) => !o)}
          className="text-xs text-gray-500 hover:text-gray-700 underline decoration-dotted underline-offset-2"
        >
          {testerOpen ? 'Hide tester' : 'Test against example text'}
        </button>
        {testerOpen && (
          <div className="mt-1.5 space-y-1.5">
            <textarea
              value={sample}
              onChange={(e) => setSample(e.target.value)}
              rows={3}
              placeholder="Paste a sample bio, post, or username here to see what would match…"
              spellCheck={false}
              className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y"
            />
            {sample && (
              <div className="text-xs px-2.5 py-1.5 rounded-lg bg-gray-50 border border-gray-200 whitespace-pre-wrap">
                {!pattern ? (
                  <span className="text-gray-400">Fix the pattern above to test it.</span>
                ) : matches.length === 0 ? (
                  <span className="text-gray-400">No match.</span>
                ) : (
                  <>
                    <p className="mb-1 text-gray-500">{matches.length} match{matches.length === 1 ? '' : 'es'}:</p>
                    <RegexMatchHighlight text={sample} matches={matches} />
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

const MAX_SUBTRACT_SCORE = -CUSTOM_GROUP_SCORE_MIN

function GroupScoreControl({ score, onChange }: { score: number; onChange: (score: number) => void }) {
  return (
    <SignedScoreControl
      score={score} onChange={onChange} maxAdd={100} maxSubtract={MAX_SUBTRACT_SCORE}
      addLabel="Points per match" subtractLabel="Points off per match"
      addTip="Raise the account's spam score by this much for each match (1–100)."
      subtractTip="Lower the account's spam score for each match (1–1000). Accounts write every field a group checks, so a spammer who adds these words gets the points off too. Only use words spammers can't easily add, like an email domain you control; a large value such as 1000 means matching accounts are never silenced, frozen or suspended."
    />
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

  const useRegex = group.useRegex ?? false

  return (
    <div className="px-3 py-2.5 space-y-2">
      <div className="flex items-start gap-2.5">
        <Toggle on={group.enabled} onToggle={() => onChange({ ...group, enabled: !group.enabled })} />
        <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 sm:gap-4">
          <span className={`text-sm font-medium ${group.enabled ? 'text-gray-800' : 'text-gray-400'}`}>
            {group.label}
          </span>
          <div className="flex items-center gap-2 shrink-0">
            {group.enabled && <GroupScoreControl score={group.score} onChange={(score) => onChange({ ...group, score })} />}
            <button onClick={onRemove} className="text-xs text-red-400 hover:text-red-600 ml-1" title="Remove group">✕</button>
          </div>
        </div>
      </div>
      {group.enabled && (
        <div className="ml-10 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <TargetCheckboxes
              targets={group.targets ?? DEFAULT_TARGETS}
              onChange={(t) => onChange({ ...group, targets: t })}
            />
            {!useRegex && (
              <>
                <span className="hidden sm:block w-px h-4 bg-gray-200" />
                <WordBoundaryCheckbox
                  wordBoundary={group.wordBoundary ?? true}
                  onChange={(v) => onChange({ ...group, wordBoundary: v })}
                />
              </>
            )}
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-gray-400">
              {useRegex ? 'One regex pattern per line' : 'One word or phrase per line'}
            </span>
            <RegexModeToggle on={useRegex} onToggle={() => onChange({ ...group, useRegex: !useRegex })} />
          </div>

          {useRegex && <RegexWarningBanner />}

          <textarea
            value={rawText}
            onChange={(e) => { setRawText(e.target.value); commitText(e.target.value) }}
            onKeyDown={(e) => { if (e.key === 'Tab') { e.preventDefault(); e.currentTarget.blur() } }}
            rows={4}
            placeholder={useRegex
              ? `One regex pattern per line, e.g:\ncasino\\d*\\nfree\\s+money`
              : `One word or phrase per line, e.g:\ncasino\nbuy now\nfree money`}
            spellCheck={false}
            className={`w-full px-3 py-2 border rounded-lg text-xs font-mono focus:outline-none focus:ring-2 resize-y ${
              useRegex ? 'border-amber-300 bg-amber-50/40 focus:ring-amber-500' : 'border-gray-200 focus:ring-indigo-500'
            }`}
          />

          {useRegex && <RegexSafetyPanel words={group.words} targets={group.targets ?? DEFAULT_TARGETS} />}
        </div>
      )}
    </div>
  )
}

export function AddGroupForm({ onAdd }: { onAdd: (group: CustomKeywordGroupConfig) => void }) {
  const [open, setOpen] = useState(false)
  const [label, setLabel] = useState('')
  const [words, setWords] = useState('')
  const [targets, setTargets] = useState<CustomKeywordGroupTargets>(NEW_GROUP_TARGETS)
  const [wordBoundary, setWordBoundary] = useState(true)
  const [useRegex, setUseRegex] = useState(false)
  // Stable across renders unless the raw text actually changes, so
  // RegexSafetyPanel's own useMemos (regex compilation, breadth-checking)
  // don't get invalidated by unrelated state changes like typing the label.
  const parsedWords = useMemo(() => words.split('\n').map((s) => s.trim()).filter(Boolean), [words])

  const submit = () => {
    if (!label.trim() || !parsedWords.length) return
    onAdd({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,  // nosemgrep: ajinabraham.njsscan.crypto.crypto_node.node_insecure_random_generator
      label: label.trim(),
      enabled: true,
      score: 15,
      words: parsedWords,
      targets,
      wordBoundary,
      useRegex,
    })
    setLabel(''); setWords(''); setTargets(NEW_GROUP_TARGETS); setWordBoundary(true); setUseRegex(false); setOpen(false)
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
        <div className="flex flex-wrap items-center gap-2">
          <TargetCheckboxes targets={targets} onChange={setTargets} />
          {!useRegex && (
            <>
              <span className="hidden sm:block w-px h-4 bg-gray-200" />
              <WordBoundaryCheckbox wordBoundary={wordBoundary} onChange={setWordBoundary} />
            </>
          )}
        </div>
      </div>
      <div>
        <div className="flex items-center justify-between gap-2 mb-1">
          <label className="text-xs text-gray-500">
            {useRegex ? 'Regex patterns (one per line)' : 'Words / phrases (one per line)'}
          </label>
          <RegexModeToggle on={useRegex} onToggle={() => setUseRegex(!useRegex)} />
        </div>
        {useRegex && <div className="mb-1.5"><RegexWarningBanner /></div>}
        <textarea
          value={words}
          onChange={(e) => setWords(e.target.value)}
          rows={4}
          placeholder={useRegex ? `casino\\d*\nfree\\s+money` : `casino\nbetting\nfree money`}
          spellCheck={false}
          className={`w-full px-3 py-2 border rounded-lg text-xs font-mono focus:outline-none focus:ring-2 resize-y ${
            useRegex ? 'border-amber-300 bg-amber-50/40 focus:ring-amber-500' : 'border-gray-200 focus:ring-indigo-500'
          }`}
        />
        {useRegex && (
          <div className="mt-1.5">
            <RegexSafetyPanel words={parsedWords} targets={targets} />
          </div>
        )}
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
