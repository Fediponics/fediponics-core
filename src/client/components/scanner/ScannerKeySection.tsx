import { TokenPinSection, type TokenPinInfo } from '../TokenPinSection.tsx'

export type ScannerKeyTokenInfo = TokenPinInfo

export function ScannerKeySection({ tokenInfo, tokenSaving, onSetPreferred, open, onOpenChange, ephemeralTokenMode }: {
  tokenInfo: ScannerKeyTokenInfo
  tokenSaving: boolean
  onSetPreferred: (id: string | null) => void
  open: boolean
  onOpenChange: (open: boolean) => void
  // When ephemeral mode is on the scheduled-scan budget-separation rationale
  // doesn't apply (no scheduled scans), and API-triggered scans use the BYO
  // bearer token instead of the pinned one — so the pin's effect narrows to
  // manual dashboard-triggered scans only. Surface that to avoid confusion.
  ephemeralTokenMode: boolean
}) {
  return (
    <TokenPinSection
      label="Api key"
      tokenInfo={tokenInfo}
      tokenSaving={tokenSaving}
      onSetPreferred={onSetPreferred}
      open={open}
      onOpenChange={onOpenChange}
      readOnlyNote="Read-only tokens can't take auto-actions and aren't selectable here."
      helpContent={
        ephemeralTokenMode ? (
          <p className="text-indigo-700">
            In ephemeral mode this account only runs manual scans you trigger from this dashboard.
            Scheduled scans are disabled, and API-triggered scans use the token from the
            <span className="font-mono bg-gray-100 px-1 rounded mx-1">Authorization</span>
            header instead.
          </p>
        ) : (
          <>
            <p>
              The scanner shares the Mastodon API rate limit with the selected user's session.
              If the scanner exhausts the limit, your own admin session gets throttled too — and vice versa.
            </p>
            <p>If nobody chooses one, the scanner runs as whoever switches it on or first runs a scan.</p>
            <p>Choosing a dedicated Mastodon admin account (e.g. <span className="font-mono bg-gray-100 px-1 rounded">@scanner-bot</span>) keeps those budgets separate so heavy scanning never blocks your interactive work.</p>
          </>
        )
      }
    />
  )
}
