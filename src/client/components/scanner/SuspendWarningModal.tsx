// Confirmation modal shown before letting the user enable the "suspend"
// auto-action threshold — suspending is destructive (posts/follows scheduled
// for deletion, Delete activities federated out) and only partially reversible.
export function SuspendWarningModal({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="bg-white rounded-lg shadow-xl max-w-md w-full mx-4 p-6 space-y-4">
        <h3 className="text-base font-semibold text-red-700">Enable account suspension?</h3>
        <p className="text-sm text-gray-700">
          Suspending a Mastodon account is <strong>destructive and partially irreversible</strong>:
        </p>
        <ul className="text-sm text-gray-700 space-y-1.5 list-disc list-inside">
          <li>The account's posts and follow relationships are <strong>scheduled for deletion</strong></li>
          <li>Your instance sends <code className="bg-gray-100 px-1 rounded text-xs">Delete</code> activities to all federated servers, asking them to remove the data too</li>
          <li>Once those deletions propagate across the network, <strong>they cannot be recalled</strong> even if you unsuspend the account</li>
        </ul>
        <p className="text-sm text-gray-500">
          Consider using <strong>Silence</strong> or <strong>Freeze</strong> instead — both are fully reversible with no network effects.
        </p>
        <div className="flex justify-end gap-3 pt-2">
          <button
            onClick={onCancel}
            className="px-3 py-1.5 text-sm rounded border border-gray-300 text-gray-700 hover:bg-gray-50"
          >
            Cancel
          </button>
          <button
            onClick={onConfirm}
            className="px-3 py-1.5 text-sm rounded bg-red-600 text-white hover:bg-red-700"
          >
            Enable suspend
          </button>
        </div>
      </div>
    </div>
  )
}
