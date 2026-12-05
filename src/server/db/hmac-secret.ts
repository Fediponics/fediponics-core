import { createHmac, randomBytes } from 'node:crypto'
import { getAppSetting, setAppSetting, setAppSettingIfAbsent } from './app-settings.js'
import { decrypt, encrypt, isEncrypted } from '../encryption.js'
import { appSettingContext } from './encryption-contexts.js'

// Build an HMAC-SHA256 hasher backed by a per-install secret in
// app_settings. Storing only the HMAC means a row carries no recoverable
// value, and the per-install secret blocks brute-forcing short values
// back to plaintext. The secret is stored encrypted, so a copy of the
// database alone can't brute-force the hashes either.
export function createHmacHasher(settingKey: string): (value: string) => string {
  let cachedSecret: string | null = null
  const getSecret = (): string => {
    if (cachedSecret) return cachedSecret
    const context = appSettingContext(settingKey)
    let stored = getAppSetting(settingKey)
    if (!stored) {
      // Re-read, so a process racing us to create the secret ends up with the same one.
      setAppSettingIfAbsent(settingKey, encrypt(randomBytes(32).toString('hex'), context))
      stored = getAppSetting(settingKey)!
    }
    const secret = decrypt(stored, context)
    // Encrypt a secret stored before secrets were encrypted; its hashes stay valid.
    if (!isEncrypted(stored)) setAppSetting(settingKey, encrypt(secret, context))
    cachedSecret = secret
    return secret
  }
  return (value: string): string => createHmac('sha256', getSecret()).update(value).digest('hex')
}
