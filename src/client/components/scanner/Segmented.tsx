export interface SegmentedOption<T extends string> {
  value: T
  label: string
  disabled?: boolean
  // Shown on hover, including while the option is disabled.
  title?: string
}

interface Props<T extends string> {
  label: string
  options: SegmentedOption<T>[]
  value: T
  onChange: (v: T) => void
  disabled?: boolean
}

// Amber segmented toggle used across the dry run panel.
export function Segmented<T extends string>({ label, options, value, onChange, disabled = false }: Props<T>) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap rounded border border-amber-200 bg-white overflow-hidden text-xs w-fit">
      {options.map((o, i) => {
        const off = disabled || !!o.disabled
        return (
          // pointer-events-none on the disabled button lets this span show its title.
          <span key={o.value} title={o.title} className={off ? 'inline-block cursor-not-allowed' : 'inline-block'}>
            <button
              type="button"
              role="radio"
              aria-checked={o.value === value}
              onClick={() => onChange(o.value)}
              disabled={off}
              className={`px-2.5 py-1 disabled:opacity-40 disabled:pointer-events-none ${i > 0 ? 'border-l border-amber-200' : ''} ${o.value === value ? 'bg-amber-100 font-medium text-amber-800' : 'text-gray-500 hover:bg-amber-50'}`}
            >
              {o.label}
            </button>
          </span>
        )
      })}
    </div>
  )
}
