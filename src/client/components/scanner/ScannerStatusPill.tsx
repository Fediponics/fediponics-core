// Scanning / Running / Stopped pill beside the Bot Scanner heading.
export function ScannerStatusPill({ scanning, enabled }: { scanning: boolean; enabled: boolean }) {
  if (scanning) {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-blue-100 text-blue-700 ring-1 ring-blue-200">
        <span className="relative flex h-2 w-2">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75" />
          <span className="relative inline-flex rounded-full h-2 w-2 bg-blue-500" />
        </span>
        Scanning…
      </span>
    )
  }
  if (enabled) {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-green-100 text-green-700 ring-1 ring-green-200">
        <span className="inline-flex rounded-full h-2 w-2 bg-green-500" />
        Running
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-gray-100 text-gray-500 ring-1 ring-gray-200">
      <span className="inline-flex rounded-full h-2 w-2 bg-gray-400" />
      Stopped
    </span>
  )
}
