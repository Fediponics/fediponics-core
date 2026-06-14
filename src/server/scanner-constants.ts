// Maps franc's ISO 639-3 codes to Mastodon's ISO 639-1 codes
export const ISO6393_TO_6391: Record<string, string> = {
  eng: 'en', deu: 'de', fra: 'fr', spa: 'es', ita: 'it',
  por: 'pt', rus: 'ru', jpn: 'ja', zho: 'zh', kor: 'ko',
  ara: 'ar', nld: 'nl', pol: 'pl', swe: 'sv', nor: 'no',
  fin: 'fi', dan: 'da', ces: 'cs', slk: 'sk', hun: 'hu',
  ron: 'ro', bul: 'bg', hrv: 'hr', srp: 'sr', ukr: 'uk',
  tur: 'tr', ell: 'el', heb: 'he', hin: 'hi', tha: 'th',
  ind: 'id', msa: 'ms', vie: 'vi', cat: 'ca', eus: 'eu',
  lit: 'lt', lav: 'lv', est: 'et', slv: 'sl', glg: 'gl',
}

export const MASTODON_TIMEOUT_MS = 20_000

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, dirname } from 'node:path'

const _dir = dirname(fileURLToPath(import.meta.url))
export const DISPOSABLE_DOMAINS = new Set(
  readFileSync(join(_dir, 'disposable_email_blocklist.conf'), 'utf8')
    .split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))
)

// Matches a domain or any of its parents against the disposable list, so that
// e.g. `foo.mailinator.com` is flagged when `mailinator.com` is listed.
export function isDisposableDomain(domain: string): boolean {
  const lower = domain.toLowerCase()
  const labels = lower.split('.')
  for (let i = 0; i < labels.length - 1; i++) {
    if (DISPOSABLE_DOMAINS.has(labels.slice(i).join('.'))) return true
  }
  return false
}

import { DEFAULT_COMMON_TLDS, DEFAULT_SUSPICIOUS_TLDS, DEFAULT_COMMON_PROVIDERS } from '../shared/scanner-defaults.js'

export const COMMON_TLDS = new Set(DEFAULT_COMMON_TLDS)
export const SUSPICIOUS_TLDS = new Set(DEFAULT_SUSPICIOUS_TLDS)
export const TOP_EMAIL_DOMAINS = new Set(DEFAULT_COMMON_PROVIDERS)
