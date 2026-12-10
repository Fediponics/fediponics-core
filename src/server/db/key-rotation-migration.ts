import db from './client.js'
import {
  UNREADABLE_PREFIX, decrypt, encrypt, isCurrent, isLoadedKeyId, loadedKeyIds, setLegacyFormatAccepted, storedKeyId,
} from '../encryption.js'
import { getAppSetting, setAppSetting } from './app-settings.js'
import {
  appSettingContext, instanceAppSecretContext, instanceSettingContext, notificationChannelContext, tokenContext,
} from './encryption-contexts.js'

interface EncryptedValue {
  value: string
  context: string
  save: (value: string) => void
}

// v1 and v2 values only: not plaintext that happens to start with 'enc:', nor values marked unreadable.
const ENCRYPTED = 'enc:v_:%'

// Set once the sweep has upgraded every v1 value; from then on v1 is refused,
// so an old v1 ciphertext can't be planted in another row and read there.
const LEGACY_RETIRED_SETTING = 'encryption_v1_retired'

// Every encrypted value in the database, with the context it was sealed with.
// A new encrypted column must be added here, or rotating the key strands it.
function encryptedValues(): EncryptedValue[] {
  const out: EncryptedValue[] = []
  const tokens = db.prepare('SELECT id, access_token FROM tokens WHERE access_token LIKE ?').all(ENCRYPTED) as { id: string; access_token: string }[]
  for (const t of tokens) {
    out.push({ value: t.access_token, context: tokenContext(t.id),
      save: v => db.prepare('UPDATE tokens SET access_token = ? WHERE id = ?').run(v, t.id) })
  }
  for (const column of ['client_secret', 'prev_client_secret'] as const) {
    const rows = db.prepare(`SELECT id, ${column} AS value FROM instances WHERE ${column} LIKE ?`).all(ENCRYPTED) as { id: string; value: string }[]
    for (const i of rows) {
      out.push({ value: i.value, context: instanceAppSecretContext(i.id),
        save: v => db.prepare(`UPDATE instances SET ${column} = ? WHERE id = ?`).run(v, i.id) })
    }
  }
  const settings = db.prepare('SELECT instance_url, key, value FROM instance_settings WHERE value LIKE ?').all(ENCRYPTED) as { instance_url: string; key: string; value: string }[]
  for (const s of settings) {
    out.push({ value: s.value, context: instanceSettingContext(s.key, s.instance_url),
      save: v => db.prepare('UPDATE instance_settings SET value = ? WHERE instance_url = ? AND key = ?').run(v, s.instance_url, s.key) })
  }
  for (const column of ['webhook_url', 'config'] as const) {
    const rows = db.prepare(`SELECT id, instance_id, ${column} AS value FROM notification_channels WHERE ${column} LIKE ?`).all(ENCRYPTED) as { id: number; instance_id: string; value: string }[]
    for (const c of rows) {
      out.push({ value: c.value, context: notificationChannelContext(c.instance_id, column),
        save: v => db.prepare(`UPDATE notification_channels SET ${column} = ? WHERE id = ?`).run(v, c.id) })
    }
  }
  const appSettings = db.prepare('SELECT key, value FROM app_settings WHERE value LIKE ?').all(ENCRYPTED) as { key: string; value: string }[]
  for (const a of appSettings) {
    out.push({ value: a.value, context: appSettingContext(a.key),
      save: v => db.prepare('UPDATE app_settings SET value = ? WHERE key = ?').run(v, a.key) })
  }
  return out
}

const REFUSING = 'Refusing to start. Is this the right FEDIPONICS_ENCRYPTION_KEY, or was FEDIPONICS_ENCRYPTION_KEY_PREVIOUS removed too early?'

// Boot canary, run by every process before it serves anything. A key id is
// derived from its key, so a v2 value needs only its key to be loaded; a
// wrong or retired-too-early key shows up as an id that isn't. v1 values name
// no key, so at least one of them must decrypt. Values the sweep marked
// unreadable are skipped, so they never block a boot.
export function verifyEncryptionKeyAgainstExistingData(): void {
  const legacyRetired = getAppSetting(LEGACY_RETIRED_SETTING) === '1'
  setLegacyFormatAccepted(!legacyRetired)
  const ids = new Set<string>()
  const legacy: EncryptedValue[] = []
  for (const v of encryptedValues()) {
    const id = storedKeyId(v.value)
    if (id === 'v1') legacy.push(v)
    else if (id) ids.add(id)
  }
  for (const id of ids) {
    if (!isLoadedKeyId(id)) throw new Error(`[encryption] Values are encrypted with key ${id}, which isn't loaded. ${REFUSING}`)
  }
  // Once retired, a v1 value can only have been planted or restored: the sweep marks it unreadable.
  if (legacy.length > 0 && !legacyRetired) {
    let lastError: unknown
    const readable = legacy.some(v => { try { decrypt(v.value, v.context); return true } catch (err) { lastError = err; return false } })
    if (!readable) {
      throw new Error(
        `[encryption] None of the ${legacy.length} legacy (v1) values decrypt with the loaded keys. ${REFUSING} ` +
        `(${lastError instanceof Error ? lastError.message : String(lastError)})`,
        { cause: lastError },
      )
    }
  }
  if (ids.size > 0 || legacy.length > 0) console.log('[encryption] Canary passed — every stored value has its key loaded')
}

// Re-encrypts every value not yet in the current format under the current key:
// legacy v1 values gain their context, and while rotating, values move off the
// previous key. A value whose key is loaded but which still won't decrypt is
// junk under every key held, so it is marked unreadable rather than left to
// block a later boot. Idempotent, so it runs on every boot.
export function reencryptWithCurrentKey(): void {
  let moved = 0
  let unreadable = 0
  db.transaction(() => {
    for (const v of encryptedValues()) {
      const id = storedKeyId(v.value)
      if (id === null || isCurrent(v.value) || (id !== 'v1' && !isLoadedKeyId(id))) continue
      try {
        v.save(encrypt(decrypt(v.value, v.context), v.context))
        moved++
      } catch {
        v.save(UNREADABLE_PREFIX + v.value)
        unreadable++
      }
    }
    // Every v1 value is now v2 or marked, so v1 is never accepted again.
    setAppSetting(LEGACY_RETIRED_SETTING, '1')
    setLegacyFormatAccepted(false)
  })()
  if (moved > 0) console.log(`[encryption] Re-encrypted ${moved} value(s) with the current key`)
  if (unreadable > 0) {
    console.warn(`[encryption] ${unreadable} value(s) could not be decrypted with any loaded key; ` +
      `marked ${UNREADABLE_PREFIX} and left in place (strip the prefix to restore one)`)
  }
  const { previous } = loadedKeyIds()
  if (!previous) return
  const stillNeeded = encryptedValues().filter(v => storedKeyId(v.value) === previous).length
  if (stillNeeded === 0) {
    console.log(`[encryption] Every value uses the current key — FEDIPONICS_ENCRYPTION_KEY_PREVIOUS (${previous}) can now be removed`)
  } else {
    console.warn(`[encryption] ${stillNeeded} value(s) still need FEDIPONICS_ENCRYPTION_KEY_PREVIOUS (${previous}); keep it set`)
  }
}
