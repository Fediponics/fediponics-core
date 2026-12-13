import { TokenPinSection, type TokenPinInfo } from './TokenPinSection.tsx'

export type OnboardingTokenInfo = TokenPinInfo & {
  last_send_warning: string | null
  last_budget_warning: string | null
  quiet_hours_start: number | null
  quiet_hours_end: number | null
  quiet_hours_tz: string | null
  max_posts_per_hour: number | null
  // The instance's Ephemeral mode: welcome posts go out only through the API.
  instance_ephemeral: boolean
}

export function OnboardingKeySection({ tokenInfo, tokenSaving, onSetPreferred, open, onOpenChange }: {
  tokenInfo: OnboardingTokenInfo
  tokenSaving: boolean
  onSetPreferred: (id: string | null) => void
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <TokenPinSection
      label="Sends as"
      tokenInfo={tokenInfo}
      tokenSaving={tokenSaving}
      onSetPreferred={onSetPreferred}
      open={open}
      onOpenChange={onOpenChange}
      readOnlyNote="Read-only tokens can't post statuses and aren't selectable here — grant write access to one of these accounts first."
      helpContent={
        <p>
          Onboarding posts send as the selected user's Mastodon account and share that user's
          API rate limit. Picking a dedicated account (e.g. <span className="font-mono bg-gray-100 px-1 rounded">@onboarding-bot</span>)
          keeps that budget separate from your own interactive session. If nobody chooses one,
          onboarding sends as whoever switches it on.
        </p>
      }
    />
  )
}
