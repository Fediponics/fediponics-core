import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { apiFetch, parseApiError, friendlyApiError, wasElevationHandled } from '../lib/api.ts'
import { refreshTabBadges } from '../lib/useTabBadges.ts'
import { sanitizeHtml, safeHref } from '../lib/sanitize.ts'
import { formatDateTime } from '../lib/formatDate.ts'
import { ApiErrorMessage } from './ApiErrorMessage.tsx'
import ConfirmActionModal from './ConfirmActionModal.tsx'
import type { AdminReport, AccountDetail, Status, ImageSettings } from './reportDetail/types.ts'
import AccountInfoSection from './reportDetail/AccountInfoSection.tsx'
import ActionRow from './reportDetail/ActionRow.tsx'
import { ImageMediaItem, VideoMediaItem } from './reportDetail/MediaItems.tsx'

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
  const [pageBlurLevel, setPageBlurLevel] = useState(() => {
    try {
      const stored = localStorage.getItem('report.blurLevel')
      return stored ? parseInt(stored, 10) : 10
    } catch {
      return 10
    }
  })
  const [warningText, setWarningText] = useState('')
  const [showWarningForm, setShowWarningForm] = useState(false)
  const [pendingAction, setPendingAction] = useState<'sensitive' | 'delete' | 'silence' | 'suspend' | 'warning' | null>(null)
  const [editingCategory, setEditingCategory] = useState(false)
  const [categoryLoading, setCategoryLoading] = useState(false)
  const [actionError, setActionError] = useState('')

  useEffect(() => {
    try {
      localStorage.setItem('report.blurLevel', pageBlurLevel.toString())
    } catch {
      /* ignore */
    }
  }, [pageBlurLevel])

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
      const res = await apiFetch(`/api/admin/reports/${reportId}`)
      if (!res.ok) throw new Error(await parseApiError(res))
      const data: AdminReport = await res.json()
      setReport(data)

      try {
        const targetRes = await apiFetch(`/api/admin/accounts/${data.target_account.id}`)
        if (targetRes.ok) {
          const targetData: AccountDetail = await targetRes.json()
          setTargetAccount(targetData)
        }
      } catch {
        // continue without full account details
      }

      try {
        let reporterData: AccountDetail | null = null
        if (data.account.id) {
          const reporterRes = await apiFetch(`/api/admin/accounts/${data.account.id}`)
          if (reporterRes.ok) {
            reporterData = await reporterRes.json()
          }
        } else {
          const searchParams = new URLSearchParams({ limit: '1' })
          searchParams.set('username', data.account.username)
          if (data.account.domain) searchParams.set('by_domain', data.account.domain)
          const searchRes = await apiFetch(`/api/admin/accounts?${searchParams}`)
          if (searchRes.ok) {
            const searchData = await searchRes.json()
            if (searchData.data && searchData.data.length > 0) {
              reporterData = searchData.data[0]
            }
          }
        }
        if (reporterData) {
          setReporterAccount(reporterData)
        }
      } catch {
        // continue without reporter details
      }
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
      const res = await apiFetch(`/api/admin/reports/${reportId}/${action}`, { method: 'POST' })
      if (!res.ok && !wasElevationHandled(res)) throw new Error(await parseApiError(res))
      await fetchReport()
    } catch (err) {
      setActionError(friendlyApiError(err instanceof Error ? err.message : 'Action failed'))
    } finally {
      setActionLoading(false)
      refreshTabBadges()
    }
  }

  const performAction = async (type: 'none' | 'sensitive' | 'silence' | 'suspend', extra?: Record<string, unknown>) => {
    if (!report) return
    setActionLoading(true)
    setActionError('')
    try {
      const res = await apiFetch(`/api/admin/accounts/${report.target_account.id}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, username: report.target_account.username, report_id: reportId, ...extra }),
      })
      if (!res.ok && !wasElevationHandled(res)) throw new Error(await parseApiError(res))
      if (!report.action_taken) {
        const resolveRes = await apiFetch(`/api/admin/reports/${reportId}/resolve`, { method: 'POST' })
        if (!resolveRes.ok && !wasElevationHandled(resolveRes)) throw new Error(await parseApiError(resolveRes))
      }
      await fetchReport()
    } catch (err) {
      setActionError(friendlyApiError(err instanceof Error ? err.message : 'Action failed'))
    } finally {
      setActionLoading(false)
      refreshTabBadges()
    }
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
        const resolveRes = await apiFetch(`/api/admin/reports/${reportId}/resolve`, { method: 'POST' })
        if (!resolveRes.ok) throw new Error(await parseApiError(resolveRes))
      }
      await fetchReport()
    } catch (err) {
      setActionError(friendlyApiError(err instanceof Error ? err.message : 'Delete failed'))
    } finally {
      setActionLoading(false)
      refreshTabBadges()
    }
  }

  const sendWarning = () => {
    if (!warningText.trim()) {
      setActionError('Please enter a warning message.')
      return
    }
    setPendingAction('warning')
  }

  const handleConfirm = async () => {
    if (pendingAction === 'delete') {
      await deleteReportedPosts()
    } else if (pendingAction === 'warning') {
      await performAction('none', { text: warningText, send_email_notification: true })
      setWarningText('')
      setShowWarningForm(false)
    } else if (pendingAction) {
      await performAction(pendingAction)
    }
    setPendingAction(null)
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
      const res = await apiFetch(`/api/admin/reports/${reportId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) throw new Error(await parseApiError(res))
      await fetchReport()
      setEditingCategory(false)
    } catch (err) {
      setActionError(friendlyApiError(err instanceof Error ? err.message : 'Failed to update category'))
    } finally {
      setCategoryLoading(false)
    }
  }

  const togglePosts = async (report: AdminReport) => {
    const hasStatuses = (report.statuses && report.statuses.length > 0) || (report.status_ids && report.status_ids.length > 0)
    if (!hasStatuses) return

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

  if (loading) {
    return <div className="text-center py-12 text-gray-400">Loading report...</div>
  }

  if (error || !report) {
    return (
      <div>
        <button
          onClick={() => navigate(`/${hostname}/reports`)}
          className="mb-4 px-3 py-1.5 text-sm text-gray-600 bg-white border border-gray-200 rounded-lg hover:bg-gray-50"
        >
          ← Back to Reports
        </button>
        {error && <ApiErrorMessage error={error} />}
      </div>
    )
  }

  return (
    <div>
      <button
        onClick={() => navigate(`/${hostname}/reports`)}
        className="mb-4 px-3 py-1.5 text-sm text-gray-600 bg-white border border-gray-200 rounded-lg hover:bg-gray-50"
      >
        ← Back to Reports
      </button>

      <div className="mb-4 bg-white border border-gray-200 rounded-lg p-4">
        <div className="flex items-center gap-3">
          <label className="text-sm font-medium text-gray-700 min-w-fit">Blur Level:</label>
          <input
            type="range"
            min="0"
            max="20"
            value={pageBlurLevel}
            onChange={(e) => setPageBlurLevel(parseInt(e.target.value, 10))}
            className="flex-1 h-2 rounded cursor-pointer"
          />
          <span className="text-sm text-gray-600 min-w-fit">{pageBlurLevel}px</span>
        </div>
      </div>

      <div className="space-y-4">
        {/* Report Header */}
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
                      onChange={(e) => updateCategory(e.target.value)}
                      disabled={categoryLoading}
                      className="text-sm px-3 py-1.5 rounded-lg capitalize font-medium border-2 border-blue-400 bg-white text-blue-700 disabled:opacity-50 focus:outline-none focus:border-blue-600"
                      autoFocus
                    >
                      <option value="spam">Spam</option>
                      <option value="violation">Violation</option>
                      <option value="other">Other</option>
                    </select>
                    <button
                      onClick={() => setEditingCategory(false)}
                      disabled={categoryLoading}
                      className="text-xs px-3 py-1.5 rounded-lg font-medium bg-gray-200 text-gray-700 hover:bg-gray-300 disabled:opacity-50 transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => setEditingCategory(true)}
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
            {(report.rule_ids && report.rule_ids.length > 0) || (report.rules && report.rules.length > 0) ? (
              <div>
                <p className="font-medium mb-1">Violated Rules</p>
                <div className="flex flex-wrap gap-1">
                  {report.rules && report.rules.length > 0 ? (
                    report.rules.map((rule) => (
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
            ) : null}
          </div>
        </div>

        {/* Target Account */}
        {targetAccount ? (
          <AccountInfoSection
            label="Reported Account"
            account={targetAccount}
            imageSettings={imageSettings}
            toggleImageSetting={toggleImageSetting}
            pageBlurLevel={pageBlurLevel}
          />
        ) : (
          <div className="bg-gray-50 rounded-lg p-4 border border-gray-200 text-sm text-gray-600">
            Unable to load full account details for reported account
          </div>
        )}

        {/* Reporter Account */}
        {reporterAccount ? (
          <AccountInfoSection
            label="Submitted by"
            account={reporterAccount}
            imageSettings={imageSettings}
            toggleImageSetting={toggleImageSetting}
            pageBlurLevel={pageBlurLevel}
          />
        ) : (
          <div className="bg-gray-50 rounded-lg p-4 border border-gray-200 text-sm text-gray-600">
            Unable to load full account details for reporter
          </div>
        )}

        {/* Reported Posts */}
        {((report.statuses && report.statuses.length > 0) || (report.status_ids && report.status_ids.length > 0)) ? (
          <div className="bg-white border border-gray-200 rounded-xl p-6">
            {(() => {
              const postCount = (report.statuses?.length ?? 0) || (report.status_ids?.length ?? 0)
              return (
                <button
                  onClick={() => togglePosts(report)}
                  className="px-4 py-2 text-sm rounded-lg font-medium bg-gray-100 text-gray-700 hover:bg-gray-200 mb-3"
                >
                  {expandedPosts[report.id] && expandedPosts[report.id] !== 'loading' && expandedPosts[report.id] !== 'error'
                    ? 'Hide posts'
                    : `Show ${postCount} reported post${postCount !== 1 ? 's' : ''}`}
                </button>
              )
            })()}

            {expandedPosts[report.id] === 'loading' && (
              <div className="text-sm text-gray-400">Loading posts…</div>
            )}
            {expandedPosts[report.id] === 'error' && (
              <div className="text-sm text-red-500">Failed to load posts.</div>
            )}
            {Array.isArray(expandedPosts[report.id]) && (
              <div className="space-y-3">
                {(expandedPosts[report.id] as Status[]).map((status, i) => (
                  <div key={status.id} className="bg-gray-50 rounded-lg p-4 border border-gray-200">
                    {status.spoiler_text && (
                      <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-3 mb-3">
                        <p className="text-xs font-bold text-yellow-800 mb-1">⚠️ CONTENT WARNING</p>
                        <p className="text-sm text-yellow-900">{status.spoiler_text}</p>
                      </div>
                    )}
                    <div
                      className="text-sm text-gray-800 mb-3 [&_a]:text-indigo-600 [&_a]:underline [&_p]:mb-1 last:[&_p]:mb-0"
                      dangerouslySetInnerHTML={{ __html: sanitizedPostContents[i] ?? '' }}
                    />
                    {status.media_attachments.length > 0 && (
                      <div className="flex flex-wrap gap-3 mb-3">
                        {status.media_attachments.map((m) => {
                          return m.type === 'image' || m.type === 'gifv' ? (
                            <ImageMediaItem
                              key={m.id}
                              m={m}
                              pageBlurLevel={pageBlurLevel}
                              imageSettings={imageSettings}
                              toggleImageSetting={toggleImageSetting}
                            />
                          ) : m.type === 'video' ? (
                            <VideoMediaItem
                              key={m.id}
                              m={m}
                              pageBlurLevel={pageBlurLevel}
                              imageSettings={imageSettings}
                              toggleImageSetting={toggleImageSetting}
                            />
                          ) : m.type === 'audio' ? (
                            <div key={m.id} className="w-full max-w-md">
                              <audio
                                controls
                                className="w-full rounded-lg border border-gray-200"
                              >
                                <source src={m.url} />
                                Your browser does not support the audio tag.
                              </audio>
                            </div>
                          ) : (
                            <a key={m.id} href={safeHref(m.url)} target="_blank" rel="noreferrer"
                              className="text-sm text-indigo-600 underline">
                              [{m.type} attachment]
                            </a>
                          )
                        })}
                      </div>
                    )}
                    <p className="text-xs text-gray-400">
                      <a href={safeHref(status.url)} target="_blank" rel="noreferrer" className="hover:underline">
                        {formatDateTime(new Date(status.created_at))}
                      </a>
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="bg-yellow-50 border border-yellow-200 rounded-xl p-6">
            <p className="text-sm text-yellow-800">
              <strong>No reported posts found.</strong> The API returned no status IDs for this report.
              {report.status_ids === null ? ' The field may not be available from your Mastodon instance version.' : ' The report may not have any posts attached.'}
            </p>
            <p className="text-xs text-yellow-700 mt-2">
              If you can see posts in the Mastodon admin UI, this may be a compatibility issue with this instance's API version.
            </p>
          </div>
        )}

        {/* Actions */}
        <div className="bg-white border border-gray-200 rounded-xl p-6 space-y-4">
          {actionError && <ApiErrorMessage error={actionError} />}

          <div className="flex gap-3 flex-wrap">
            {report.action_taken && (
              <button
                onClick={toggleResolve}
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
              onClick={toggleResolve}
            />

            {(report.statuses?.some(s => s.media_attachments.length > 0) || report.status_ids?.length) && (
              <ActionRow
                label="Mark Sensitive"
                description="The media in the reported posts will be marked as sensitive and a strike will be recorded to help you escalate on future infractions by the same account."
                variant="caution"
                disabled={actionLoading}
                onClick={() => setPendingAction('sensitive')}
              />
            )}

            <ActionRow
              label="Delete Posts"
              description="The reported posts will be deleted and a strike will be recorded to help you escalate on future infractions by the same account."
              variant="destructive"
              disabled={actionLoading || !(report.status_ids?.length || report.statuses?.length)}
              onClick={() => setPendingAction('delete')}
            />

            <ActionRow
              label="Limit"
              description="The account will be visible only to those who already follow it or manually look it up, severely limiting its reach. Can always be reverted. Closes all reports against this account."
              variant="destructive"
              disabled={actionLoading}
              onClick={() => setPendingAction('silence')}
              alreadyAppliedMessage={targetAccount?.silenced ? 'Account is already limited' : undefined}
            />

            <ActionRow
              label="Suspend"
              description="The account and all its contents will be inaccessible and eventually deleted, and interacting with it will be impossible. Reversible within 30 days. Closes all reports against this account."
              variant="destructive-solid"
              disabled={actionLoading}
              onClick={() => setPendingAction('suspend')}
              alreadyAppliedMessage={targetAccount?.suspended ? 'Account is already suspended' : undefined}
            />

            {!showWarningForm ? (
              <ActionRow
                label="Send Warning…"
                description="Send a custom message to the account and close the report."
                variant="info"
                disabled={actionLoading}
                onClick={() => setShowWarningForm(true)}
              />
            ) : (
              <div className="w-full space-y-2">
                <textarea
                  value={warningText}
                  onChange={(e) => setWarningText(e.target.value)}
                  placeholder="Warning message to send to the user..."
                  rows={3}
                  className="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 resize-y"
                />
                <div className="flex gap-2">
                  <button
                    onClick={sendWarning}
                    disabled={actionLoading || !warningText.trim()}
                    className="px-3 py-1.5 text-sm rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 font-medium"
                  >
                    Send Warning
                  </button>
                  <button
                    onClick={() => { setShowWarningForm(false); setWarningText('') }}
                    className="px-3 py-1.5 text-sm rounded-lg bg-gray-100 text-gray-700 hover:bg-gray-200 font-medium"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {pendingAction && report && targetAccount && (
          <ConfirmActionModal
            action={pendingAction}
            acct={report.target_account.username + (report.target_account.domain ? `@${report.target_account.domain}` : '')}
            reportId={reportId}
            isLocal={!report.target_account.domain}
            isSpam={report.category === 'spam'}
            loading={actionLoading}
            onConfirm={handleConfirm}
            onCancel={() => setPendingAction(null)}
          />
        )}
      </div>
    </div>
  )
}
