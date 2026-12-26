// Scanning / Running / Stopped pill beside the Bot Scanner heading.
// With onClick it is a button (it toggles the Recent runs list).
export function ScannerStatusPill({ scanning, enabled, onClick, pressed }: {
  scanning: boolean
  enabled: boolean
  onClick?: () => void
  pressed?: boolean
}) {
  const [label, tone, dot] = scanning
    ? ['Scanning…', 'bg-blue-100 text-blue-700 ring-blue-200', null]
    : enabled
      ? ['Running', 'bg-green-100 text-green-700 ring-green-200', 'bg-green-500']
      : ['Stopped', 'bg-gray-100 text-gray-500 ring-gray-200', 'bg-gray-400']
  const content = (
    <>
      {dot
        ? <span className={`inline-flex rounded-full h-2 w-2 ${dot}`} />
        : (
          <span className="relative flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75" />
            <span className="relative inline-flex rounded-full h-2 w-2 bg-blue-500" />
          </span>
        )}
      {label}
    </>
  )
  const className = `inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold ring-1 ${tone}`
  if (!onClick) return <span className={className}>{content}</span>
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={pressed}
      title={pressed ? 'Hide recent runs' : 'Show recent runs'}
      className={`${className} cursor-pointer hover:brightness-95`}
    >
      {content}
    </button>
  )
}
