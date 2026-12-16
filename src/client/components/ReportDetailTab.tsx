import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { apiFetch, apiSend, friendlyApiError, HandledApiError } from '../lib/api.ts'
import { refreshTabBadges } from '../lib/useTabBadges.ts'
import { sanitizeHtml } from '../lib/sanitize.ts'
import { ApiErrorMessage } from './ApiErrorMessage.tsx'
import ConfirmActionModal, { warningParams, type WarningInput } from './ConfirmActionModal.tsx'
import type { AdminReport, AccountDetail, Status, ImageSettings } from './reportDetail/types.ts'
import AccountInfoSection from './reportDetail/AccountInfoSection.tsx'
import BlurLevelControl, { usePageBlurLevel } from './reportDetail/BlurLevelControl.tsx'
import ReportHeaderCard from './reportDetail/ReportHeaderCard.tsx'
import ReportedPostsSection from './reportDetail/ReportedPostsSection.tsx'
import ReportActionsCard, { type ReportAction } from './reportDetail/ReportActionsCard.tsx'
import { fetchReporterAccount, fetchTargetAccount, reportHasPosts } from './reportDetail/reportData.ts'

export default function ReportDetailTab({ reportId, instanceUrl }: { reportId: string; instanceUrl: string }) {
  const navigate = useNavigate()
  const hostname = new URL(instanceUrl).hostname
  const [report, setReport] = useState<AdminReport | null>(null)
  const [targetAccount, setTargetAccount] = useState<AccountDetail | null>(null)
  const [reporterAccount, setReporterAccount] = useState<AccountDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [actionLoading, setActionLoading] = useState(false)
  const [expandedPosts, setExpandedPosts] = useState<Record<string, Status[] | 'loading' | 'error'>>({})
  const [imageSettings, setImageSettings] = useState<Record<string, ImageSettings>>({})
  const [pageBlurLevel, setPageBlurLevel] = usePageBlurLevel()
  const [pendingAction, setPendingAction] = useState<ReportAction | null>(null)
  const [editingCategory, setEditingCategory] = useState(false)
  const [categoryLoading, setCategoryLoading] = useState(false)
  const [actionError, setActionError] = useState('')

  const toggleImageSetting = (imageId: string, setting: 'grayscale') => {
    setImageSettings((prev) => {
      const current = prev[imageId] ?? { grayscale: true }
      return {
        ...prev,
        [imageId]: {
          ...current,
          [setting]: !current[setting],
        },
      }
    })
  }

  const fetchReport = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await apiSend(`/api/admin/reports/${reportId}`)
      const data: AdminReport = await res.json()
      setReport(data)

      const targetData = await fetchTargetAccount(data)
      if (targetData) setTargetAccount(targetData)
      const reporterData = await fetchReporterAccount(data)
      if (reporterData) setReporterAccount(reporterData)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load report')
    } finally {
      setLoading(false)
    }
  }, [reportId])

  useEffect(() => {
    fetchReport()
  }, [fetchReport])

  const toggleResolve = async () => {
    if (!report) return
    setActionLoading(true)
    setActionError('')
    try {
      const action = report.action_taken ? 'reopen' : 'resolve'
      await apiSend(`/api/admin/reports/${reportId}/${action}`, { method: 'POST' })
      await fetchReport()
    } catch (err) {
      if (!(err instanceof HandledApiError)) setActionError(friendlyApiError(err instanceof Error ? err.message : 'Action failed'))
    } finally {
      setActionLoading(false)
      refreshTabBadges()
    }
  }

  // Resolves true once Mastodon has applied the action, even if the follow-up
  // resolve or reload fails, so the caller knows not to offer a retry.
  const performAction = async (type: 'none' | 'sensitive' | 'silence' | 'suspend', extra?: Record<string, unknown>): Promise<boolean> => {
    if (!report) return false
    setActionLoading(true)
    setActionError('')
    let applied = false
    try {
      await apiSend(`/api/admin/accounts/${report.target_account.id}/action`, {
        method: 'POST',
        json: { type, username: report.target_account.username, report_id: reportId, ...extra },
      })
      applied = true
      if (!report.action_taken) await apiSend(`/api/admin/reports/${reportId}/resolve`, { method: 'POST' })
      await fetchReport()
    } catch (err) {
      if (!(err instanceof HandledApiError)) setActionError(friendlyApiError(err instanceof Error ? err.message : 'Action failed'))
    } finally {
      setActionLoading(false)
      refreshTabBadges()
    }
    return applied
  }

  const deleteReportedPosts = async () => {
    if (!report) return
    const ids = report.statuses?.map(s => s.id) ?? report.status_ids ?? []
    if (ids.length === 0) {
      setActionError('No reported posts to delete.')
      return
    }
    setActionLoading(true)
    setActionError('')
    try {
      const results = await Promise.allSettled(
        ids.map(id =>
          apiFetch(`/api/statuses/${id}`, { method: 'DELETE' })
            .then(res => { if (!res.ok) throw new Error(`${res.status}`) })
        )
      )
      const failures = results.filter(r => r.status === 'rejected').length
      if (failures > 0) {
        setActionError(`${ids.length - failures} deleted, ${failures} failed. Report left open.`)
      } else if (!report.action_taken) {
        await apiSend(`/api/admin/reports/${reportId}/resolve`, { method: 'POST' })
      }
      await fetchReport()
    } catch (err) {
      if (!(err instanceof HandledApiError)) setActionError(friendlyApiError(err instanceof Error ? err.message : 'Delete failed'))
    } finally {
      setActionLoading(false)
      refreshTabBadges()
    }
  }

  // A failed action keeps the modal open, with the error and the warning text.
  // Deleting always closes it: some posts may be gone, so a retry isn't clean.
  const handleConfirm = async (warning: WarningInput) => {
    let close = true
    if (pendingAction === 'delete') {
      await deleteReportedPosts()
    } else if (pendingAction === 'warning') {
      close = await performAction('none', warningParams(warning))
    } else if (pendingAction) {
      close = await performAction(pendingAction, warningParams(warning))
    }
    if (close) setPendingAction(null)
  }

  const openAction = (action: ReportAction) => {
    setActionError('')
    setPendingAction(action)
  }

  const updateCategory = async (newCategory: string) => {
    if (!report || newCategory === report.category) {
      setEditingCategory(false)
      return
    }
    setCategoryLoading(true)
    setActionError('')
    try {
      const body: { category: string; rule_ids?: string[] } = { category: newCategory }
      // When switching away from 'violation', existing rule_ids must be cleared
      // to satisfy Mastodon's `validates :rule_ids, absence: true, if: ... && !violation?`
      if (newCategory !== 'violation') {
        body.rule_ids = []
      }
      await apiSend(`/api/admin/reports/${reportId}`, { method: 'PUT', json: body })
      await fetchReport()
      setEditingCategory(false)
    } catch (err) {
      setActionError(friendlyApiError(err instanceof Error ? err.message : 'Failed to update category'))
    } finally {
      setCategoryLoading(false)
    }
  }

  const togglePosts = async (report: AdminReport) => {
    if (!reportHasPosts(report)) return

    if (expandedPosts[report.id]) {
      setExpandedPosts((prev) => { const next = { ...prev }; delete next[report.id]; return next })
      return
    }

    if (report.statuses && report.statuses.length > 0) {
      setExpandedPosts((prev) => ({ ...prev, [report.id]: report.statuses as Status[] }))
      return
    }

    if (!report.status_ids || report.status_ids.length === 0) return

    setExpandedPosts((prev) => ({ ...prev, [report.id]: 'loading' }))
    try {
      const statuses = await Promise.all(
        report.status_ids.map(async (sid) => {
          const res = await apiFetch(`/api/statuses/${sid}`)
          if (!res.ok) throw new Error(`${res.status}`)
          return await res.json() as Status
        })
      )
      setExpandedPosts((prev) => ({ ...prev, [report.id]: statuses }))
    } catch {
      setExpandedPosts((prev) => ({ ...prev, [report.id]: 'error' }))
    }
  }

  const sanitizedPostContents = useMemo(() => {
    if (!report) return []
    const posts = expandedPosts[report.id]
    if (!Array.isArray(posts)) return []
    return posts.map(s => sanitizeHtml(s.content))
  }, [expandedPosts, report])

  const backButton = (
    <button
      onClick={() => navigate(`/${hostname}/reports`)}
      className="mb-4 px-3 py-1.5 text-sm text-gray-600 bg-white border border-gray-200 rounded-lg hover:bg-gray-50"
    >
      ← Back to Reports
    </button>
  )

  if (loading) {
    return <div className="text-center py-12 text-gray-400">Loading report...</div>
  }

  if (error || !report) {
    return (
      <div>
        {backButton}
        {error && <ApiErrorMessage error={error} />}
      </div>
    )
  }

  const imageProps = { imageSettings, toggleImageSetting, pageBlurLevel }

  return (
    <div>
      {backButton}

      <BlurLevelControl value={pageBlurLevel} onChange={setPageBlurLevel} />

      <div className="space-y-4">
        <ReportHeaderCard
          report={report}
          editingCategory={editingCategory}
          categoryLoading={categoryLoading}
          onEditCategory={() => setEditingCategory(true)}
          onCancelEdit={() => setEditingCategory(false)}
          onCategoryChange={updateCategory}
        />

        {targetAccount ? (
          <AccountInfoSection label="Reported Account" account={targetAccount} {...imageProps} />
        ) : (
          <div className="bg-gray-50 rounded-lg p-4 border border-gray-200 text-sm text-gray-600">
            Unable to load full account details for reported account
          </div>
        )}

        {reporterAccount ? (
          <AccountInfoSection label="Submitted by" account={reporterAccount} {...imageProps} />
        ) : (
          <div className="bg-gray-50 rounded-lg p-4 border border-gray-200 text-sm text-gray-600">
            Unable to load full account details for reporter
          </div>
        )}

        <ReportedPostsSection
          report={report}
          posts={expandedPosts[report.id]}
          sanitizedContents={sanitizedPostContents}
          onToggle={() => togglePosts(report)}
          {...imageProps}
        />

        <ReportActionsCard
          report={report}
          instanceUrl={instanceUrl}
          targetAccount={targetAccount}
          actionError={actionError}
          actionLoading={actionLoading}
          onToggleResolve={toggleResolve}
          onOpenAction={openAction}
        />

        {pendingAction && report && targetAccount && (
          <ConfirmActionModal
            action={pendingAction}
            acct={report.target_account.username + (report.target_account.domain ? `@${report.target_account.domain}` : '')}
            reportId={reportId}
            isLocal={!report.target_account.domain}
            isSpam={report.category === 'spam'}
            instanceHost={hostname}
            displayName={targetAccount.account.display_name}
            rules={report.rules?.map(r => r.text)}
            reportCategory={report.category}
            loading={actionLoading}
            error={actionError}
            onConfirm={handleConfirm}
            onCancel={() => { if (!actionLoading) setPendingAction(null) }}
          />
        )}
      </div>
    </div>
  )
}
