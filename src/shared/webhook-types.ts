// Shared between the webhook receiver (server/create-app.ts, server/db/webhook-deliveries.ts)
// and the settings UI (client/components/settings/WebhookSection.tsx) so the two
// can't drift out of sync on which outcomes exist.
export type WebhookDeliveryOutcome =
  | 'no_secret_configured'
  | 'missing_signature'
  | 'bad_signature'
  | 'invalid_json'
  | 'ignored_event'
  | 'processed'

export interface WebhookDelivery {
  id: number
  received_at: number
  event: string | null
  username: string | null
  signature_present: boolean
  signature_valid: boolean
  outcome: WebhookDeliveryOutcome
  // Sent to the pre-UUID numeric webhook URL; Mastodon needs the new URL.
  via_legacy_id: boolean
}
