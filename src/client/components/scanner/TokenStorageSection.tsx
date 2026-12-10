// Panel-only: the two radios (Store / Ephemeral) with brief descriptions.
// Detailed ephemeral content lives in EphemeralModeInfo — see TriggerModeSection.
export function TokenStorageSection({
  ephemeralTokenMode,
  setEphemeralTokenMode,
}: {
  ephemeralTokenMode: boolean
  // Side-effect-aware setter: callers (BotScannerTab) also disable
  // interval/webhook polling when ephemeral is turned on.
  setEphemeralTokenMode: (v: boolean) => void
}) {
  return (
    <div className="border border-gray-100 rounded-lg divide-y divide-gray-100">
      <label className={`flex items-start gap-2.5 px-3 py-2.5 cursor-pointer ${!ephemeralTokenMode ? 'bg-indigo-50' : ''}`}>
        <input
          type="radio"
          name="token-storage"
          className="mt-1 h-4 w-4 text-indigo-600 focus:ring-indigo-500"
          checked={!ephemeralTokenMode}
          onChange={() => setEphemeralTokenMode(false)}
        />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium text-gray-800">Store OAuth token</p>
          <p className="text-xs text-gray-500">Default. Scheduled scans, webhooks, and manual scans all work. The token stays in the app as long as a feature relies on it (or you've pinned it); otherwise signing out clears it.</p>
        </div>
      </label>

      <label className={`flex items-start gap-2.5 px-3 py-2.5 cursor-pointer ${ephemeralTokenMode ? 'bg-indigo-50' : ''}`}>
        <input
          type="radio"
          name="token-storage"
          className="mt-1 h-4 w-4 text-indigo-600 focus:ring-indigo-500"
          checked={ephemeralTokenMode}
          onChange={() => setEphemeralTokenMode(true)}
        />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium text-gray-800">Ephemeral — API only</p>
          <p className="text-xs text-gray-500">
            Maximum security: the OAuth token is deleted from this app when you log out, even if another feature uses it,
            and your other devices signed in with it are signed out too.
            Turning this on also deletes stored tokens nobody is signed in with. Trigger scans via the bot-scanner API instead.
          </p>
        </div>
      </label>
    </div>
  )
}
