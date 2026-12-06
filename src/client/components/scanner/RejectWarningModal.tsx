function ConfirmModal({ title, titleClass, confirmLabel, confirmClass, onCancel, onConfirm, children }: {
  title: string; titleClass: string; confirmLabel: string; confirmClass: string
  onCancel: () => void; onConfirm: () => void; children: React.ReactNode
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="bg-white rounded-lg shadow-xl max-w-md w-full mx-4 p-6 space-y-4">
        <h3 className={`text-base font-semibold ${titleClass}`}>{title}</h3>
        {children}
        <div className="flex justify-end gap-3 pt-2">
          <button onClick={onCancel} className="px-3 py-1.5 text-sm rounded border border-gray-300 text-gray-700 hover:bg-gray-50">
            Cancel
          </button>
          <button onClick={onConfirm} className={`px-3 py-1.5 text-sm rounded text-white ${confirmClass}`}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

const PENDING_RULE = (
  <p className="text-sm text-gray-700">
    Accounts still <strong>awaiting approval</strong> are then rejected, approved or left in the queue for a moderator —
    they're no longer silenced, frozen or suspended.
    Silence, freeze and suspend apply once an account is approved, including when it scores higher later.
  </p>
)

// Confirmation before enabling auto-reject of accounts awaiting approval —
// Mastodon deletes the signup outright, so it can't be undone.
export function RejectWarningModal({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  return (
    <ConfirmModal
      title="Reject pending accounts automatically?" titleClass="text-violet-700"
      confirmLabel="Enable reject" confirmClass="bg-violet-600 hover:bg-violet-700"
      onCancel={onCancel} onConfirm={onConfirm}
    >
      {PENDING_RULE}
      <ul className="text-sm text-gray-700 space-y-1.5 list-disc list-inside">
        <li>The signup is <strong>deleted immediately</strong> — it can't be undone, so a real person caught by mistake has to sign up again</li>
        <li>
          The username <strong>and email</strong> are freed, so the same person can sign up again straight away
          (a suspension blocks the email for 30 days)
        </li>
        <li>Mastodon doesn't send rejected accounts a message</li>
      </ul>
    </ConfirmModal>
  )
}

// Confirmation before enabling auto-approve: a low score only means nothing
// suspicious was found, not that the account is a real person.
export function ApproveWarningModal({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  return (
    <ConfirmModal
      title="Approve pending accounts automatically?" titleClass="text-emerald-700"
      confirmLabel="Enable approve" confirmClass="bg-emerald-600 hover:bg-emerald-700"
      onCancel={onCancel} onConfirm={onConfirm}
    >
      {PENDING_RULE}
      <ul className="text-sm text-gray-700 space-y-1.5 list-disc list-inside">
        <li>A low score means <strong>nothing suspicious was found</strong>, not that it's a real person — a careful spammer can score low</li>
        <li>Your moderators no longer see these accounts in the approval queue, or read their sign-up reason</li>
        <li>An account is never auto-approved when one of its lookups failed, since the score could be missing signals</li>
        <li>Approved accounts keep being rescanned, so silence, freeze and suspend still catch one that scores higher later</li>
      </ul>
    </ConfirmModal>
  )
}

// Shown instead of the warning when the instance lets anyone sign up.
export function RejectUnavailableModal({ action, instanceUrl, onClose }: {
  action: 'reject' | 'approve'; instanceUrl: string; onClose: () => void
}) {
  const Action = action === 'reject' ? 'Reject' : 'Approve'
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="bg-white rounded-lg shadow-xl max-w-md w-full mx-4 p-6 space-y-4">
        <h3 className="text-base font-semibold text-gray-800">{Action} needs sign-up approvals</h3>
        <p className="text-sm text-gray-700">
          Your instance lets <strong>anyone sign up</strong>, so new accounts are approved straight away
          and there's never a pending account to {action}.
        </p>
        <p className="text-sm text-gray-700">
          Mastodon can only {action} accounts that are still waiting for approval. To use it, set <strong>Who can sign-up</strong> to
          {' '}<strong>Approval required for sign up</strong> in Mastodon's{' '}
          <a href={`${instanceUrl}/admin/settings/registrations`} target="_blank" rel="noopener noreferrer" className="text-indigo-600 hover:underline">registration settings</a>,
          then come back here.
        </p>
        <p className="text-sm text-gray-500">Until then, silence, freeze and suspend cover every new account.</p>
        <div className="flex justify-end pt-2">
          <button onClick={onClose} className="px-3 py-1.5 text-sm rounded border border-gray-300 text-gray-700 hover:bg-gray-50">
            Got it
          </button>
        </div>
      </div>
    </div>
  )
}
