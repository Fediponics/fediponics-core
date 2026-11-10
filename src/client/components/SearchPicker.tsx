import { useEffect, useRef, useState, type KeyboardEvent } from 'react'

export interface PickerOption {
  id: string
  label: string
  // Secondary text under the label, e.g. an organization's instance count.
  hint?: string
}

interface Props {
  // For a <label htmlFor>.
  id: string
  value: PickerOption | null
  onChange: (option: PickerOption | null) => void
  // Called with what's typed ('' on focus); should return a short list.
  // Keep it stable (useCallback): a new function each render searches again.
  search: (query: string) => Promise<PickerOption[]>
  // Shown when nothing is chosen, e.g. "All organizations".
  placeholder: string
}

const DEBOUNCE_MS = 200

// A type-to-search replacement for a <select> whose options can number in the
// thousands: only the matches for what's typed are ever fetched or rendered.
export function SearchPicker({ id, value, onChange, search, placeholder }: Props) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<PickerOption[]>([])
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle')
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  // Only the latest search's reply is applied, so a slow one can't overwrite a newer one.
  const version = useRef(0)

  useEffect(() => {
    if (!open) return
    const mine = ++version.current
    const timer = setTimeout(() => {
      setStatus('loading')
      search(query.trim())
        .then(found => { if (mine === version.current) { setResults(found); setActive(0); setStatus('idle') } })
        .catch(() => { if (mine === version.current) setStatus('error') })
    }, DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [open, query, search])

  const close = () => { setOpen(false); setQuery('') }
  const choose = (option: PickerOption | null) => {
    onChange(option)
    close()
    inputRef.current?.blur()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive(a => Math.min(a + 1, results.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(a - 1, 0)) }
    else if (e.key === 'Enter' && open && results[active]) { e.preventDefault(); choose(results[active]) }
    else if (e.key === 'Escape') { close(); inputRef.current?.blur() }
  }

  const listId = `${id}-options`
  return (
    <div className="relative">
      <div className="flex items-center gap-1">
        <input
          ref={inputRef}
          id={id}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && results[active] ? `${listId}-${active}` : undefined}
          autoComplete="off"
          // While typing, show the query; otherwise, what's chosen.
          value={open ? query : value?.label ?? ''}
          placeholder={open && value ? value.label : placeholder}
          onFocus={() => setOpen(true)}
          onBlur={close}
          onChange={e => { setQuery(e.target.value); setOpen(true) }}
          onKeyDown={onKeyDown}
          className="w-56 px-2 py-1 border border-gray-200 rounded-lg text-sm bg-white text-gray-900 placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />
        {value && (
          <button type="button" onClick={() => choose(null)} className="text-xs text-gray-400 hover:text-gray-700">
            Clear
          </button>
        )}
      </div>
      {open && (
        <ul
          id={listId}
          role="listbox"
          className="absolute z-20 mt-1 w-72 max-h-72 overflow-y-auto bg-white border border-gray-200 rounded-lg shadow-lg py-1 text-sm"
        >
          {results.map((option, i) => (
            <li
              key={option.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              // mousedown, not click: it lands before the input's blur closes the list.
              onMouseDown={e => { e.preventDefault(); choose(option) }}
              onMouseEnter={() => setActive(i)}
              className={`px-3 py-1.5 cursor-pointer ${i === active ? 'bg-indigo-50 text-indigo-700' : 'text-gray-700'}`}
            >
              <div className="truncate">{option.label}</div>
              {option.hint && <div className="text-xs text-gray-400 truncate">{option.hint}</div>}
            </li>
          ))}
          {results.length === 0 && (
            <li className="px-3 py-1.5 text-gray-400">
              {status === 'error' ? "Couldn't search. Try again." : status === 'loading' ? 'Searching…' : 'No matches'}
            </li>
          )}
        </ul>
      )}
    </div>
  )
}
