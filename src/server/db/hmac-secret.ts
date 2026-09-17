import { createHmac, randomBytes } from 'node:crypto'
import { getAppSetting, setAppSetting } from './app-settings.js'

// Build an HMAC-SHA256 hasher backed by a per-install secret in
// app_settings. Storing only the HMAC means a row carries no recoverable
// value, and the per-install secret blocks brute-forcing short values
// back to plaintext. Shared by every value-hashing cache so the
// derivation lives in one place.
export function createHmacHasher(settingKey: string): (value: string) => string {
  let cachedSecret: string | null = null
  const getSecret = (): string => {
    if (cachedSecret) return cachedSecret
    let secret = getAppSetting(settingKey)
    if (!secret) {
      secret = randomBytes(32).toString('hex')
      setAppSetting(settingKey, secret)
    }
    cachedSecret = secret
    return secret
  }
  return (value: string): string => createHmac('sha256', getSecret()).update(value).digest('hex')
}
