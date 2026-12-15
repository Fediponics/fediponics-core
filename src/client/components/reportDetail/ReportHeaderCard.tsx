import { formatDateTime } from '../../lib/formatDate.ts'
import type { AdminReport } from './types.ts'

export default function ReportHeaderCard({ report, editingCategory, categoryLoading, onEditCategory, onCancelEdit, onCategoryChange }: {
  report: AdminReport
  editingCategory: boolean
  categoryLoading: boolean
  onEditCategory: () => void
  onCancelEdit: () => void
  onCategoryChange: (category: string) => void
}) {
  return (
    <div className={`bg-white border rounded-xl p-6 ${
      report.action_taken ? 'border-gray-200' : 'border-orange-200'
    }`}>
      <div className="flex items-start justify-between mb-4">
        <div className="flex-1">
          <h1 className="text-2xl font-bold text-gray-900 mb-2">Report #{report.id}</h1>
          <div className="flex items-center gap-2 flex-wrap">
            {editingCategory ? (
              <div className="flex items-center gap-2">
                <select
                  value={report.category}
                  onChange={(e) => onCategoryChange(e.target.value)}
                  disabled={categoryLoading}
                  className="text-sm px-3 py-1.5 rounded-lg capitalize font-medium border-2 border-blue-400 bg-white text-blue-700 disabled:opacity-50 focus:outline-none focus:border-blue-600"
                  autoFocus
                >
                  <option value="spam">Spam</option>
                  <option value="violation">Violation</option>
                  <option value="other">Other</option>
                </select>
                <button
                  onClick={onCancelEdit}
                  disabled={categoryLoading}
                  className="text-xs px-3 py-1.5 rounded-lg font-medium bg-gray-200 text-gray-700 hover:bg-gray-300 disabled:opacity-50 transition-colors"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                onClick={onEditCategory}
                title="Click to change category"
                className="bg-blue-100 text-blue-700 text-sm px-4 py-1.5 rounded-lg capitalize font-medium hover:bg-blue-200 active:bg-blue-300 transition-colors border-2 border-blue-200 hover:border-blue-300 flex items-center gap-2 group"
              >
                <span>{report.category}</span>
                <span className="opacity-0 group-hover:opacity-100 transition-opacity text-xs">✎</span>
              </button>
            )}
            {report.action_taken && (
              <span className="bg-green-100 text-green-700 text-sm px-3 py-1 rounded-full font-medium">
                Resolved
              </span>
            )}
            {report.forwarded && (
              <span className="bg-purple-100 text-purple-700 text-sm px-3 py-1 rounded-full font-medium">
                Forwarded
              </span>
            )}
          </div>
        </div>
        <div className="text-right text-sm text-gray-600">
          <p>Created: {formatDateTime(new Date(report.created_at))}</p>
          {report.action_taken_at && (
            <p>Resolved: {formatDateTime(new Date(report.action_taken_at))}</p>
          )}
        </div>
      </div>

      {report.comment && (
        <div className="bg-gray-50 rounded-lg p-4 mb-4 border border-gray-200">
          <p className="text-xs font-semibold text-gray-700 mb-2">REPORT COMMENT</p>
          <p className="text-sm text-gray-800">{report.comment}</p>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 text-xs text-gray-600">
        {report.assigned_account && (
          <div>
            <p className="font-medium">Assigned to</p>
            <p>@{report.assigned_account.username}</p>
          </div>
        )}
        <ViolatedRules report={report} />
      </div>
    </div>
  )
}

function ViolatedRules({ report }: { report: AdminReport }) {
  const rules = report.rules && report.rules.length > 0 ? report.rules : null
  if (!rules && !(report.rule_ids && report.rule_ids.length > 0)) return null
  return (
    <div>
      <p className="font-medium mb-1">Violated Rules</p>
      <div className="flex flex-wrap gap-1">
        {rules ? (
          rules.map((rule) => (
            <span key={rule.id} className="bg-orange-100 text-orange-700 text-xs px-2 py-1 rounded font-medium" title={rule.text}>
              {rule.text}
            </span>
          ))
        ) : (
          report.rule_ids?.map((ruleId) => (
            <span key={ruleId} className="bg-orange-100 text-orange-700 text-xs px-2 py-1 rounded font-medium">
              Rule {ruleId}
            </span>
          ))
        )}
      </div>
    </div>
  )
}
