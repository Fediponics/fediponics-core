import { dbClient } from './client.js'
import type { WebhookDelivery, WebhookDeliveryOutcome } from '../../shared/webhook-types.js'

export type { WebhookDelivery, WebhookDeliveryOutcome } from '../../shared/webhook-types.js'

// Debug trail for the /webhooks/:instanceId receiver. Only ever written for a
// known instance (see create-app.ts): deliveries to an unrecognized
// instanceId are never recorded, matching that handler's anti-enumeration
// stance of not distinguishing "no such instance" from "bad signature".

interface RawRow {
  id: number
  received_at: number
  event: string | null
  username: string | null
  signature_present: number
  signature_valid: number
  outcome: string
  via_legacy_id: number
}

function toDelivery(row: RawRow): WebhookDelivery {
  return {
    id: row.id,
    received_at: row.received_at,
    event: row.event,
    username: row.username,
    signature_present: row.signature_present === 1,
    signature_valid: row.signature_valid === 1,
    outcome: row.outcome as WebhookDeliveryOutcome,
    via_legacy_id: row.via_legacy_id === 1,
  }
}

// Capped per instance so a misbehaving or hostile sender can't grow this
// table without bound; each insert trims anything past the most recent 5.
const MAX_DELIVERIES_PER_INSTANCE = 5

export async function recordWebhookDelivery(
  instanceId: string,
  fields: {
    event: string | null
    username: string | null
    signaturePresent: boolean
    signatureValid: boolean
    outcome: WebhookDeliveryOutcome
    viaLegacyId?: boolean
  }
): Promise<void> {
  await dbClient.transaction((tx) => {
    tx.run(
      `INSERT INTO webhook_deliveries
         (instance_id, event, username, signature_present, signature_valid, outcome, via_legacy_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        instanceId,
        fields.event,
        fields.username,
        fields.signaturePresent ? 1 : 0,
        fields.signatureValid ? 1 : 0,
        fields.outcome,
        fields.viaLegacyId ? 1 : 0,
      ]
    )
    tx.run(
      `DELETE FROM webhook_deliveries
       WHERE instance_id = ? AND id NOT IN (
         SELECT id FROM webhook_deliveries WHERE instance_id = ? ORDER BY id DESC LIMIT ?
       )`,
      [instanceId, instanceId, MAX_DELIVERIES_PER_INSTANCE]
    )
  })
}

export async function listWebhookDeliveries(instanceId: string, limit = 5): Promise<WebhookDelivery[]> {
  const rows = await dbClient.all<RawRow>(
    'SELECT * FROM webhook_deliveries WHERE instance_id = ? ORDER BY id DESC LIMIT ?', [instanceId, limit]
  )
  return rows.map(toDelivery)
}
