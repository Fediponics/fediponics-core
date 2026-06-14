import db from './client.js'
import { encrypt, isEncrypted } from '../encryption.js'
import { SENSITIVE_INSTANCE_KEYS } from './instances.js'

export function migrateEncryptAtRest(): void {
  let count = 0

  const tokens = db.prepare('SELECT id, access_token FROM tokens').all() as { id: number; access_token: string }[]
  for (const t of tokens) {
    if (!isEncrypted(t.access_token)) {
      db.prepare('UPDATE tokens SET access_token = ? WHERE id = ?').run(encrypt(t.access_token), t.id)
      count++
    }
  }

  const instances = db.prepare('SELECT id, client_secret FROM instances').all() as { id: number; client_secret: string }[]
  for (const i of instances) {
    if (!isEncrypted(i.client_secret)) {
      db.prepare('UPDATE instances SET client_secret = ? WHERE id = ?').run(encrypt(i.client_secret), i.id)
      count++
    }
  }

  const webhooks = db.prepare('SELECT instance_id, webhook_secret FROM bot_scanner_config WHERE webhook_secret IS NOT NULL').all() as { instance_id: number; webhook_secret: string }[]
  for (const w of webhooks) {
    if (!isEncrypted(w.webhook_secret)) {
      db.prepare('UPDATE bot_scanner_config SET webhook_secret = ? WHERE instance_id = ?').run(encrypt(w.webhook_secret), w.instance_id)
      count++
    }
  }

  for (const key of SENSITIVE_INSTANCE_KEYS) {
    const rows = db.prepare('SELECT instance_url, value FROM instance_settings WHERE key = ?').all(key) as { instance_url: string; value: string }[]
    for (const row of rows) {
      if (!isEncrypted(row.value)) {
        db.prepare('UPDATE instance_settings SET value = ? WHERE instance_url = ? AND key = ?').run(encrypt(row.value), row.instance_url, key)
        count++
      }
    }
  }

  if (count > 0) console.log(`[encryption] Migrated ${count} plaintext value(s) to encrypted storage`)
}
