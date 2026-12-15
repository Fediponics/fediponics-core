import type { Config } from './types.ts'

// `large` is the master switch, sized and coloured as the bot scanner's.
export function Toggle({ on, label, disabled, large, onClick }: { on: boolean; label: string; disabled?: boolean; large?: boolean; onClick: () => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={onClick}
      className={`relative inline-flex items-center rounded-full transition-colors shrink-0 disabled:opacity-50 disabled:cursor-not-allowed ${
        large ? `h-7 w-12 ${on ? 'bg-green-500' : 'bg-gray-200'}` : `h-5 w-8 ${on ? 'bg-indigo-500' : 'bg-gray-200'}`}`}>
      <span className={`inline-block transform rounded-full bg-white shadow transition-transform ${
        large ? `h-5 w-5 ${on ? 'translate-x-6' : 'translate-x-1'}` : `h-3.5 w-3.5 ${on ? 'translate-x-3.5' : 'translate-x-0.5'}`}`} />
    </button>
  )
}

export function Disclosure({ title, className = '', children }: { title: string; className?: string; children: React.ReactNode }) {
  return (
    <details className={`bg-white border border-gray-200 rounded-xl px-4 py-3 group ${className}`}>
      <summary className="text-xs font-semibold uppercase tracking-wide text-gray-400 cursor-pointer select-none marker:content-none flex items-center gap-2">
        <span className="text-gray-400 transition-transform group-open:rotate-90">▸</span>
        {title}
      </summary>
      <div className="pt-3 space-y-2">{children}</div>
    </details>
  )
}

const STATUS_PILLS = {
  stopped: ['Stopped', 'bg-gray-100 text-gray-500 ring-gray-200', 'bg-gray-400'],
  connected: ['Running', 'bg-green-100 text-green-700 ring-green-200', 'bg-green-500'],
  error: ['Stream error', 'bg-amber-100 text-amber-800 ring-amber-200', 'bg-amber-500'],
  reconnecting: ['Reconnecting', 'bg-amber-100 text-amber-800 ring-amber-200', 'bg-amber-500'],
  starting: ['Starting', 'bg-gray-100 text-gray-600 ring-gray-200', 'bg-gray-400'],
} as const

function pillFor(config: Config): keyof typeof STATUS_PILLS {
  if (!config.enabled) return 'stopped'
  switch (config.stream_status) {
    case 'connected': return 'connected'
    case 'error': return 'error'
    case 'connecting':
    case 'reconnecting': return 'reconnecting'
    default: return 'starting'
  }
}

// The page title's status pill, styled as the bot scanner's.
export function StatusPill({ config }: { config: Config }) {
  const [label, cls, dot] = STATUS_PILLS[pillFor(config)]
  return (
    <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold ring-1 ${cls}`}>
      <span className={`inline-flex rounded-full h-2 w-2 ${dot}`} />
      {label}
    </span>
  )
}

export function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string
}) {
  return (
    <div className="flex rounded-md border border-gray-200 overflow-hidden bg-white text-xs" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" onClick={() => onChange(o.value)} aria-pressed={value === o.value}
          className={`px-2.5 py-1 ${value === o.value ? 'bg-gray-100 text-gray-800 font-medium' : 'text-gray-500 hover:bg-gray-50'}`}>
          {o.label}
        </button>
      ))}
    </div>
  )
}
