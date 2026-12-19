import { formatDateTime } from '../../lib/formatDate.ts'
import type { ScannerConfig } from './types.ts'

// The last scan's error, service errors and warnings, with a Clear button.
// Renders nothing when there are none (a rate-limit error has its own banner).
export function ScanAlertsPanel({ config, isRateLimited, onClear }: {
  config: ScannerConfig
  isRateLimited: boolean
  onClear: () => void
}) {
  const showError = !!config.last_run_error && !isRateLimited
  // Warnings and service errors come from the last successful run (last_run_at);
  // a run error is newer and carries its own time.
  const hasRunNotes = (config.last_run_service_errors?.length ?? 0) > 0 || (config.last_run_warnings?.length ?? 0) > 0
  if (!showError && !hasRunNotes) return null
  return (
    <div className="rounded-xl border border-gray-200 overflow-hidden">
      <div className="flex items-center justify-between px-4 py-2 bg-gray-50 border-b border-gray-200">
        <span className="text-xs text-gray-500">
          {hasRunNotes && config.last_run_at ? `From scan on ${formatDateTime(new Date(config.last_run_at))}` : 'From last scan'}
        </span>
        <button onClick={onClear} className="text-xs text-gray-400 hover:text-gray-700">
          ✕ Clear
        </button>
      </div>
      {showError && (
        <div className="bg-red-50 text-red-700 text-sm px-4 py-3 border-b border-gray-100">
          <span className="font-semibold">
            Scanner error{config.last_run_error_at ? ` (${formatDateTime(new Date(config.last_run_error_at))})` : ''}:
          </span> {config.last_run_error}
        </div>
      )}
      {config.last_run_service_errors?.map((err, i) => (
        <div key={i} className="bg-amber-50 text-amber-700 text-sm px-4 py-2.5 border-b border-amber-100 last:border-b-0">
          {err}
        </div>
      ))}
      {config.last_run_warnings?.map((warning, i) => (
        <div key={`w-${i}`} className="bg-amber-50 text-amber-700 text-sm px-4 py-2.5 border-b border-amber-100 last:border-b-0">
          {warning}
        </div>
      ))}
    </div>
  )
}
