import db from './client.js'
import { encrypt, isEncrypted, V1_PREFIX } from '../encryption.js'
import { instanceAppSecretContext, instanceSettingContext, tokenContext } from './encryption-contexts.js'
import { SENSITIVE_INSTANCE_KEYS } from './instances.js'
import { ERASED_CREDENTIAL } from './tokens.js'

export function migrateEncryptAtRest(): void {
  let count = 0

  // Erased credentials used to be stored encrypted; an empty plaintext has an
  // empty middle segment. Store them as the plain marker instead.
  count += db.prepare(`UPDATE tokens SET access_token = ? WHERE access_token LIKE ? || '%::%'`).run(ERASED_CREDENTIAL, V1_PREFIX).changes

  const tokens = db.prepare('SELECT id, access_token FROM tokens').all() as { id: string; access_token: string }[]
  for (const t of tokens) {
    // The erased marker is plain on purpose.
    if (t.access_token === ERASED_CREDENTIAL) continue
    if (!isEncrypted(t.access_token)) {
      db.prepare('UPDATE tokens SET access_token = ? WHERE id = ?').run(encrypt(t.access_token, tokenContext(t.id)), t.id)
      count++
    }
  }

  const instances = db.prepare('SELECT id, client_secret FROM instances').all() as { id: string; client_secret: string }[]
  for (const i of instances) {
    if (!isEncrypted(i.client_secret)) {
      db.prepare('UPDATE instances SET client_secret = ? WHERE id = ?').run(encrypt(i.client_secret, instanceAppSecretContext(i.id)), i.id)
      count++
    }
  }

  // webhook_secret used to live here too (bot_scanner_config), until it moved
  // to instance_settings (migration 022); now covered by the generic sweep
  // below via SENSITIVE_INSTANCE_KEYS, same as ipqs_api_key/abuseipdb_api_key.
  for (const key of SENSITIVE_INSTANCE_KEYS) {
    const rows = db.prepare('SELECT instance_url, value FROM instance_settings WHERE key = ?').all(key) as { instance_url: string; value: string }[]
    for (const row of rows) {
      if (!isEncrypted(row.value)) {
        db.prepare('UPDATE instance_settings SET value = ? WHERE instance_url = ? AND key = ?')
          .run(encrypt(row.value, instanceSettingContext(key, row.instance_url)), row.instance_url, key)
        count++
      }
    }
  }

  if (count > 0) console.log(`[encryption] Migrated ${count} plaintext value(s) to encrypted storage`)
}
