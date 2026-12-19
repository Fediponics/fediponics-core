import { formatDateTime } from '../../lib/formatDate.ts'
import { SCANNER_ACTION_TRIGGER_LABEL } from '../../../shared/scanner-action-types.ts'
import type { RecentScanRun } from '../../../shared/scanner-run-history.ts'
import { CollapsiblePanel } from './CollapsiblePanel.tsx'

function runLabel(run: RecentScanRun): string {
  const what = run.kind === 'handles' ? 'Named accounts' : 'Scan'
  return run.trigger ? `${what} · ${SCANNER_ACTION_TRIGGER_LABEL[run.trigger]}` : what
}

// The last few real runs, kept in server memory only.
export function RecentRunsPanel({ runs }: { runs: RecentScanRun[] | undefined }) {
  if (!runs || runs.length === 0) return null
  const failed = runs.filter((r) => !r.ok).length
  const summary = `${runs.length} since the last restart${failed ? ` · ${failed} failed` : ''}`
  return (
    <CollapsiblePanel compact title="Recent runs" summary={summary}>
      <ul className="divide-y divide-gray-100">
        {runs.map((run, i) => (
          <li key={`${run.at}-${i}`} className="flex gap-3 py-1.5">
            <span className={run.ok ? 'text-green-600' : 'text-red-600'} aria-label={run.ok ? 'Succeeded' : 'Failed'}>
              {run.ok ? '✓' : '✗'}
            </span>
            <span className="text-gray-500 whitespace-nowrap">{formatDateTime(new Date(run.at))}</span>
            <span className="text-gray-500 whitespace-nowrap">{runLabel(run)}</span>
            {run.ok
              ? <span>Checked {run.checked}, actioned {run.actioned}</span>
              : <span className="text-red-700 break-words min-w-0">{run.error}</span>}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-gray-400">Kept in memory only, so the list starts again after each server restart or deploy.</p>
    </CollapsiblePanel>
  )
}
