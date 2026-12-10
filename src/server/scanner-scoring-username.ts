import { DEFAULT_USERNAME_SIGNALS, effectiveMatchTiers, matchTierScore, withValidSimilarUsernameOptions, withValidUsernameTemplateOptions } from '../shared/scanner-signal-configs.js'
import type {
  SimilarUsernameSignalCheck, SimilarUsernameStrictness, UsernameSignalsConfig, UsernameTemplateOptions, UsernameTemplateSignalCheck,
} from '../shared/scanner-signal-configs.js'
import type { ScoredSignal } from '../shared/scanner-action-types.js'
import type { SignalKey } from '../shared/scanner-signal-labels.js'

export function scoreUsernameSignals(
  username: string,
  originalUsername: string,
  opts: UsernameSignalsConfig,
): { score: number; reasons: string[]; signals: ScoredSignal[] } {
  let score = 0
  const reasons: string[] = []
  const signals: ScoredSignal[] = []
  const sig = (key: SignalKey, s: number, detail?: string) => signals.push({ key, score: s, detail })

  if (opts.trailingDigits.enabled) {
    const s = opts.trailingDigits.score
    if (/\d{6,}$/.test(username)) {  // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos
      score += s; sig('trailingDigits', s); reasons.push(`Username ends with 6+ digits (+${s})`)
    } else if (/\d{4,}$/.test(username)) {  // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos
      const pts = Math.round(s * 0.72); score += pts; sig('trailingDigits', pts); reasons.push(`Username ends with 4+ digits (+${pts})`)
    } else if (/\d{2,}$/.test(username)) {  // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos
      const pts = Math.round(s * 0.32); score += pts; sig('trailingDigits', pts); reasons.push(`Username ends with numbers (+${pts})`)
    }
  }

  const digits = (username.match(/\d/g) ?? []).length
  const digitRatio = digits / username.length
  if (opts.digitRatio.enabled) {
    const s = opts.digitRatio.score
    if (digitRatio > 0.5) {
      score += s; sig('digitRatio', s, `${Math.round(digitRatio * 100)}%`); reasons.push(`Username is >50% digits (${Math.round(digitRatio * 100)}%) (+${s})`)
    } else if (digitRatio > 0.35) {
      const pts = Math.round(s * 0.5); score += pts; sig('digitRatio', pts, `${Math.round(digitRatio * 100)}%`); reasons.push(`Username has high digit ratio (${Math.round(digitRatio * 100)}%) (+${pts})`)
    }
  }

  const letters = (username.match(/[a-z]/g) ?? [])
  if (opts.vowelRatio.enabled && letters.length >= 5) {
    const s = opts.vowelRatio.score
    const vowels = letters.filter((c) => 'aeiou'.includes(c)).length
    const vowelRatio = vowels / letters.length
    if (vowelRatio < 0.1) {
      score += s; sig('vowelRatio', s); reasons.push(`Almost no vowels in username (looks randomly generated) (+${s})`)
    } else if (vowelRatio < 0.2) {
      const pts = Math.round(s * 0.48); score += pts; sig('vowelRatio', pts); reasons.push(`Very few vowels in username (+${pts})`)
    }
  }

  if (opts.hex.enabled && (/^[a-f0-9]{8,}$/i.test(username) || /[a-f0-9]{4}-[a-f0-9]{4}/.test(username) || isPrefixedHex(username))) {  // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos
    const s = opts.hex.score; score += s
    sig('hex', s)
    reasons.push(`Username looks like a UUID or hex string (+${s})`)
  }

  if (opts.length.enabled) {
    const s = opts.length.score
    if (username.length > 24) {
      score += s; sig('length', s, String(username.length)); reasons.push(`Unusually long username (${username.length} chars) (+${s})`)
    } else if (username.length > 18) {
      const pts = Math.round(s * 0.5); score += pts; sig('length', pts, String(username.length)); reasons.push(`Long username (${username.length} chars) (+${pts})`)
    }
  }

  if (opts.consonantRun.enabled && /[bcdfghjklmnpqrstvwxyz]{5,}/i.test(username.replace(/\d/g, ''))) {  // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos
    const s = opts.consonantRun.score; score += s
    sig('consonantRun', s)
    reasons.push(`Username contains long consonant run (hard to pronounce) (+${s})`)
  }

  // Bots frequently generate "realistic" usernames this way; real users almost never do.
  if (opts.botPattern.enabled) {
    const s = opts.botPattern.score
    if (/^[A-Z][a-z]+_[A-Z][a-z]+$/.test(originalUsername)) {
      score += s; sig('botPattern', s); reasons.push(`Username matches FirstName_LastName template (common bot naming pattern) (+${s})`)
    } else if (/^[A-Za-z]{4,}\d{2}[a-z]{2}$/i.test(originalUsername)) {
      const pts = Math.round(s * 0.9); score += pts; sig('botPattern', pts); reasons.push(`Username matches Name+NNxx template (e.g. Vissarion43nu) (+${pts})`)
    }
  }

  return { score, reasons, signals }
}

// Splits off the longest tail of `chars`: 'ms7788a59e' → { prefix: 'ms', body: '7788a59e' } for hex.
function splitTail(username: string, inTail: (c: string) => boolean): { prefix: string; body: string } {
  let i = username.length
  while (i > 0 && inTail(username[i - 1])) i--
  return { prefix: username.slice(0, i), body: username.slice(i) }
}
const isDigit = (c: string) => c >= '0' && c <= '9'
const isHexChar = (c: string) => isDigit(c) || (c >= 'a' && c <= 'f')
const splitHexTail = (username: string) => splitTail(username, isHexChar)

// Mixed digits and a–f letters, with a letter after a digit, so words like
// 'facade', plain numbers and name+digits ('abe12345678') don't count.
function isMixedHex(body: string): boolean {
  const digits = (body.match(/\d/g) ?? []).length
  const firstDigit = body.search(/\d/)
  return digits >= 2 && body.length - digits >= 2 && /[a-f]/.test(body.slice(firstDigit + 1))
}

// A short letter prefix before a long hex run, e.g. ms7788a59ecb77be6d.
function isPrefixedHex(username: string): boolean {
  const { prefix, body } = splitHexTail(username)
  return prefix.length <= 4 && /^[a-z_]*$/.test(prefix) && body.length >= 12 && isMixedHex(body)
}

const { enabled: _e, score: _s, ...USERNAME_TEMPLATE_DEFAULTS } = DEFAULT_USERNAME_SIGNALS.usernameTemplate

// `split` is the shortest prefix length leaving a random tail.
interface UsernameTemplate { name: string; split: number; kind: 'digits' | 'hex' }

// A short prefix plus a long random-looking tail. A hex tail wins over a digit
// one, so a hex tail that happens to end in digits keeps its whole length.
export function usernameTemplate(username: string, opts: UsernameTemplateOptions = USERNAME_TEMPLATE_DEFAULTS): UsernameTemplate | null {
  const name = username.toLowerCase()
  if (opts.hexTails) {
    const { prefix, body } = splitHexTail(name)
    if (body.length >= opts.minTailLength && prefix.length <= opts.maxPrefixLength && isMixedHex(body)) {
      return { name, split: prefix.length, kind: 'hex' }
    }
  }
  const { prefix, body: digitTail } = splitTail(name, isDigit)
  const split = prefix.length
  if (opts.digitTails && digitTail.length >= opts.minTailLength && split <= opts.maxPrefixLength) {
    return { name, split, kind: 'digits' }
  }
  return null
}

// The prefix length two names share a template at, or null. Each is cut at the
// later of their splits, so a prefix letter that happens to be hex (ad7788…)
// still lines up with ms7788…. Digit tails always need the same prefix: names
// plus birthdates or phone numbers share the shape by chance.
function sharedTemplateSplit(a: UsernameTemplate, b: UsernameTemplate, opts: UsernameTemplateOptions): number | null {
  if (a.kind !== b.kind || a.name.length !== b.name.length) return null
  const split = Math.max(a.split, b.split)
  if (split > opts.maxPrefixLength || a.name.length - split < opts.minTailLength) return null
  if (a.kind === 'hex' && !(isMixedHex(a.name.slice(split)) && isMixedHex(b.name.slice(split)))) return null
  const exact = a.kind === 'digits' || opts.prefixMatch === 'exact'
  if (exact && a.name.slice(0, split) !== b.name.slice(0, split)) return null
  return split
}

function describeTemplate(self: UsernameTemplate, matches: readonly { t: UsernameTemplate; split: number }[]): string {
  const split = Math.max(...matches.map((m) => m.split))
  const prefix = self.name.slice(0, split)
  const sharedPrefix = matches.every((m) => m.t.name.startsWith(prefix))
  const head = !split ? '' : sharedPrefix ? `"${prefix}" + ` : `${split} characters + `
  return `${head}${self.name.length - split} random ${self.kind === 'digits' ? 'digits' : 'hex characters'}`
}

const SIMILAR_USERNAME_MAX_LISTED = 3
const { minLength, strictness } = DEFAULT_USERNAME_SIGNALS.similarUsername
const SIMILAR_USERNAME_DEFAULTS = { minLength, strictness }

// Edits allowed between two skeletons, by the shorter one's length.
function maxEdits(strictness: SimilarUsernameStrictness, shorter: number): number {
  if (strictness === 'strict') return 1
  if (strictness === 'loose') return shorter >= 12 ? 3 : 2
  return shorter >= 10 ? 2 : 1
}

// Digits and underscores are the cheapest variations, so they're ignored.
function usernameSkeleton(username: string): string {
  return username.toLowerCase().replace(/[\d_]/g, '')
}

// Optimal-string-alignment distance (edits plus adjacent swaps), giving up past `max`.
function editDistanceWithin(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false
  let prev2: number[] = []
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    let rowMin = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let d = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, prev2[j - 2] + 1)
      cur.push(d)
      if (d < rowMin) rowMin = d
    }
    if (rowMin > max) return false
    prev2 = prev
    prev = cur
  }
  return prev[b.length] <= max
}

export function isSimilarUsername(
  a: string, b: string,
  opts: Pick<SimilarUsernameSignalCheck, 'minLength' | 'strictness'> = SIMILAR_USERNAME_DEFAULTS,
): boolean {
  const sa = usernameSkeleton(a)
  const sb = usernameSkeleton(b)
  const shorter = Math.min(sa.length, sb.length)
  if (shorter < opts.minLength) return false
  return editDistanceWithin(sa, sb, maxEdits(opts.strictness, shorter))
}

// Scores near-identical usernames elsewhere in the same scan batch (e.g. Victorinnoent / Victorinnocen).
export function scoreSimilarUsernames(
  username: string,
  batchUsernames: readonly string[],
  rawCheck: Partial<SimilarUsernameSignalCheck> | undefined,
): { score: number; reasons: string[]; signals: ScoredSignal[] } {
  const empty = { score: 0, reasons: [], signals: [] }
  const check = withValidSimilarUsernameOptions(rawCheck, SIMILAR_USERNAME_DEFAULTS)
  if (!check.enabled || batchUsernames.length < 2) return empty
  const self = username.toLowerCase()
  const matches = batchUsernames.filter((other) => other.toLowerCase() !== self && isSimilarUsername(self, other, check))
  if (!matches.length) return empty
  const pts = matchTierScore(effectiveMatchTiers(check, 'similarUsername'), matches.length)
  if (pts <= 0) return empty
  const listed = matches.slice(0, SIMILAR_USERNAME_MAX_LISTED).map((m) => `@${m}`).join(', ')
  const more = matches.length > SIMILAR_USERNAME_MAX_LISTED ? `, +${matches.length - SIMILAR_USERNAME_MAX_LISTED} more` : ''
  const who = matches.length === 1 ? 'another account' : `${matches.length} other accounts`
  return {
    score: pts,
    reasons: [`Username similar to ${who} in this scan batch (${listed}${more}) (+${pts})`],
    signals: [{ key: 'similarUsername', score: pts, detail: String(matches.length) }],
  }
}

// Scores other accounts in the batch built from the same template (e.g. ms7788a59ecb77be6d / msc0cf710b58930f48).
export function scoreUsernameTemplates(
  username: string,
  batchUsernames: readonly string[],
  rawCheck: Partial<UsernameTemplateSignalCheck> | undefined,
): { score: number; reasons: string[]; signals: ScoredSignal[] } {
  const empty = { score: 0, reasons: [], signals: [] }
  const check = withValidUsernameTemplateOptions(rawCheck, USERNAME_TEMPLATE_DEFAULTS)
  if (!check.enabled || batchUsernames.length < 2) return empty
  const self = usernameTemplate(username, check)
  if (!self) return empty
  const matches: { other: string; t: UsernameTemplate; split: number }[] = []
  for (const other of batchUsernames) {
    const t = other.toLowerCase() === self.name ? null : usernameTemplate(other, check)
    const split = t && sharedTemplateSplit(self, t, check)
    if (t && split != null) matches.push({ other, t, split })
  }
  if (!matches.length) return empty
  const pts = matchTierScore(effectiveMatchTiers(check, 'usernameTemplate'), matches.length)
  if (pts <= 0) return empty
  const listed = matches.slice(0, SIMILAR_USERNAME_MAX_LISTED).map((m) => `@${m.other}`).join(', ')
  const more = matches.length > SIMILAR_USERNAME_MAX_LISTED ? `, +${matches.length - SIMILAR_USERNAME_MAX_LISTED} more` : ''
  const who = matches.length === 1 ? 'another account' : `${matches.length} other accounts`
  const shape = describeTemplate(self, matches)
  return {
    score: pts,
    reasons: [`Username follows the same template as ${who} in this scan batch (${shape}: ${listed}${more}) (+${pts})`],
    signals: [{ key: 'usernameTemplate', score: pts, detail: String(matches.length) }],
  }
}
