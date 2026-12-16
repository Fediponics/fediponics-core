import { ApiErrorMessage } from '../ApiErrorMessage.tsx'
import ActionRow from './ActionRow.tsx'
import type { AccountDetail, AdminReport } from './types.ts'

export type ReportAction = 'sensitive' | 'delete' | 'silence' | 'suspend' | 'warning'

export default function ReportActionsCard({ report, instanceUrl, targetAccount, actionError, actionLoading, onToggleResolve, onOpenAction }: {
  report: AdminReport
  instanceUrl: string
  targetAccount: AccountDetail | null
  actionError: string
  actionLoading: boolean
  onToggleResolve: () => void
  onOpenAction: (action: ReportAction) => void
}) {
  return (
    <div className="bg-white border border-gray-200 rounded-xl p-6 space-y-4">
      {actionError && <ApiErrorMessage error={actionError} />}

      <div className="flex gap-3 flex-wrap">
        {report.action_taken && (
          <button
            onClick={onToggleResolve}
            disabled={actionLoading}
            className="px-4 py-2 text-sm rounded-lg font-medium disabled:opacity-50 bg-gray-100 text-gray-700 hover:bg-gray-200"
          >
            Reopen
          </button>
        )}
        <a
          href={`${instanceUrl}/admin/reports/${report.id}`}
          target="_blank"
          rel="noreferrer"
          className="px-4 py-2 text-sm text-indigo-600 rounded-lg font-medium bg-indigo-50 hover:bg-indigo-100"
        >
          View on instance →
        </a>
      </div>

      <div className="border-t border-gray-100 pt-4 space-y-3">
        <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Decide which action to take</p>

        <ActionRow
          label="Mark as resolved"
          description="No action will be taken against the reported account, no strike recorded, and the report will be closed."
          variant="neutral"
          disabled={actionLoading}
          onClick={onToggleResolve}
        />

        {Boolean(report.statuses?.some(s => s.media_attachments.length > 0) || report.status_ids?.length) && (
          <ActionRow
            label="Mark Sensitive"
            description="The media in the reported posts will be marked as sensitive and a strike will be recorded to help you escalate on future infractions by the same account."
            variant="caution"
            disabled={actionLoading}
            onClick={() => onOpenAction('sensitive')}
          />
        )}

        <ActionRow
          label="Delete Posts"
          description="The reported posts will be deleted and a strike will be recorded to help you escalate on future infractions by the same account."
          variant="destructive"
          disabled={actionLoading || !(report.status_ids?.length || report.statuses?.length)}
          onClick={() => onOpenAction('delete')}
        />

        <ActionRow
          label="Limit"
          description="The account will be visible only to those who already follow it or manually look it up, severely limiting its reach. Can always be reverted. Closes all reports against this account."
          variant="destructive"
          disabled={actionLoading}
          onClick={() => onOpenAction('silence')}
          alreadyAppliedMessage={targetAccount?.silenced ? 'Account is already limited' : undefined}
        />

        <ActionRow
          label="Suspend"
          description="The account and all its contents will be inaccessible and eventually deleted, and interacting with it will be impossible. Reversible within 30 days. Closes all reports against this account."
          variant="destructive-solid"
          disabled={actionLoading}
          onClick={() => onOpenAction('suspend')}
          alreadyAppliedMessage={targetAccount?.suspended ? 'Account is already suspended' : undefined}
        />

        <ActionRow
          label="Send Warning…"
          description="Send a custom message to the account and close the report."
          variant="info"
          disabled={actionLoading}
          onClick={() => onOpenAction('warning')}
        />
      </div>
    </div>
  )
}
