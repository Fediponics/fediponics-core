import type { UsernameSignalsConfig } from '../shared/scanner-signal-configs.js'

export function scoreUsernameSignals(
  username: string,
  originalUsername: string,
  opts: UsernameSignalsConfig,
): { score: number; reasons: string[] } {
  let score = 0
  const reasons: string[] = []

  if (opts.trailingDigits.enabled) {
    const s = opts.trailingDigits.score
    if (/\d{6,}$/.test(username)) {
      score += s; reasons.push(`Username ends with 6+ digits (+${s})`)
    } else if (/\d{4,}$/.test(username)) {
      const pts = Math.round(s * 0.72); score += pts; reasons.push(`Username ends with 4+ digits (+${pts})`)
    } else if (/\d{2,}$/.test(username)) {
      const pts = Math.round(s * 0.32); score += pts; reasons.push(`Username ends with numbers (+${pts})`)
    }
  }

  const digits = (username.match(/\d/g) ?? []).length
  const digitRatio = digits / username.length
  if (opts.digitRatio.enabled) {
    const s = opts.digitRatio.score
    if (digitRatio > 0.5) {
      score += s; reasons.push(`Username is >50% digits (${Math.round(digitRatio * 100)}%) (+${s})`)
    } else if (digitRatio > 0.35) {
      const pts = Math.round(s * 0.5); score += pts; reasons.push(`Username has high digit ratio (${Math.round(digitRatio * 100)}%) (+${pts})`)
    }
  }

  const letters = (username.match(/[a-z]/g) ?? [])
  if (opts.vowelRatio.enabled && letters.length >= 5) {
    const s = opts.vowelRatio.score
    const vowels = letters.filter((c) => 'aeiou'.includes(c)).length
    const vowelRatio = vowels / letters.length
    if (vowelRatio < 0.1) {
      score += s; reasons.push(`Almost no vowels in username (looks randomly generated) (+${s})`)
    } else if (vowelRatio < 0.2) {
      const pts = Math.round(s * 0.48); score += pts; reasons.push(`Very few vowels in username (+${pts})`)
    }
  }

  if (opts.hex.enabled && (/^[a-f0-9]{8,}$/i.test(username) || /[a-f0-9]{4}-[a-f0-9]{4}/.test(username))) {
    const s = opts.hex.score; score += s
    reasons.push(`Username looks like a UUID or hex string (+${s})`)
  }

  if (opts.length.enabled) {
    const s = opts.length.score
    if (username.length > 24) {
      score += s; reasons.push(`Unusually long username (${username.length} chars) (+${s})`)
    } else if (username.length > 18) {
      const pts = Math.round(s * 0.5); score += pts; reasons.push(`Long username (${username.length} chars) (+${pts})`)
    }
  }

  if (opts.consonantRun.enabled && /[bcdfghjklmnpqrstvwxyz]{5,}/i.test(username.replace(/\d/g, ''))) {
    const s = opts.consonantRun.score; score += s
    reasons.push(`Username contains long consonant run (hard to pronounce) (+${s})`)
  }

  // Bots frequently generate "realistic" usernames this way; real users almost never do.
  if (opts.botPattern.enabled) {
    const s = opts.botPattern.score
    if (/^[A-Z][a-z]+_[A-Z][a-z]+$/.test(originalUsername)) {
      score += s; reasons.push(`Username matches FirstName_LastName template (common bot naming pattern) (+${s})`)
    } else if (/^[A-Za-z]{4,}\d{2}[a-z]{2}$/i.test(originalUsername)) {
      const pts = Math.round(s * 0.9); score += pts; reasons.push(`Username matches Name+NNxx template (e.g. Vissarion43nu) (+${pts})`)
    }
  }

  return { score, reasons }
}
