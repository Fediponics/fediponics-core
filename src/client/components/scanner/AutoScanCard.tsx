import { formatDateTime } from '../../lib/formatDate.ts'
import type { ScannerEnableNotice } from '../../lib/scannerExtraSections.tsx'

// The "Automatic scanning" on/off card. A deployment's notices join onto its bottom edge.
export function AutoScanCard({
  enabled, lastRunAt, saving, ephemeralTokenMode, webhookOnly, onToggle, notices, onShowChecks,
}: {
  enabled: boolean
  lastRunAt: string | null | undefined
  saving: boolean
  ephemeralTokenMode: boolean
  // Webhook active with interval scanning off: new accounts are scored as they arrive.
  webhookOnly: boolean
  onToggle: () => void
  notices: ScannerEnableNotice[]
  onShowChecks: (query: string) => void
}) {
  return (
    <div>
      <div className={`bg-white border p-5 transition-colors ${notices.length > 0 ? 'rounded-t-xl' : 'rounded-xl'} ${enabled ? 'border-green-200' : 'border-gray-200'}`}>
        <div className="flex items-center gap-3">
          <button
            onClick={onToggle}
            disabled={saving || ephemeralTokenMode}
            title={ephemeralTokenMode ? 'Disabled in ephemeral mode — see below' : undefined}
            className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
              enabled ? 'bg-green-500' : 'bg-gray-200'
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                enabled ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
          <div>
            <p className="font-semibold text-gray-900">Automatic scanning</p>
            <p className="text-xs text-gray-500 mt-0.5">
              {webhookOnly
                ? 'Scores new accounts immediately when Mastodon pushes an account.created webhook.'
                : 'Periodically checks the 80 newest local accounts and scores them for bot-like signals.'}
              {enabled
                ? lastRunAt
                  ? ` Last run: ${formatDateTime(new Date(lastRunAt))}`
                  : ' Running now for the first time…'
                : ' Currently stopped.'}
            </p>
            {ephemeralTokenMode && (
              <p className="text-xs text-indigo-700 mt-1">
                Disabled while ephemeral mode is on — there's no long-lived token for a scheduler or webhook to use.
                Trigger scans externally via the bot-scanner API instead.
              </p>
            )}
          </div>
        </div>
      </div>
      {notices.map((Notice, i) => (
        <Notice key={i} scannerEnabled={enabled} showChecks={onShowChecks} />
      ))}
    </div>
  )
}
