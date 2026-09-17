// Format/zero-width characters used to break up keywords (v<ZWSP>iagra):
// ZWSP/ZWNJ/ZWJ, word-joiner, BOM, Mongolian vowel separator, soft
// hyphen, legacy bidi overrides, modern bidi isolates.
const ZERO_WIDTH_RE = new RegExp(
  '[\\u200B-\\u200D\\u2060\\uFEFF\\u180E\\u00AD\\u202A-\\u202E\\u2066-\\u2069]',
  'g',
)

// Detection-only regex (narrower than ZERO_WIDTH_RE), excluding ZWJ
// (legitimate in emoji sequences), ZWNJ (Persian/Hindi/Bengali), and
// LRM/RLM (mixed-script text) — what remains is overwhelmingly evasion.
export const INVISIBLE_CHARS_DETECT_RE = new RegExp(
  '[\\u200B\\u2060\\uFEFF\\u180E\\u00AD\\u202A-\\u202E\\u2066-\\u2069]',
  'g',
)

// Confusables: Cyrillic/Greek letters whose glyphs look like Latin letters.
// Hand-rolled subset of Unicode TR39. NFKD handles math/script alphabets and
// fullwidth, so we don't need entries for those here.

// Strict — high-confidence visual identicals in common fonts; adding an
// entry should never false-positive on legitimate text.
const STRICT_CONFUSABLES: Record<string, string> = {
  // Cyrillic uppercase
  'А': 'A', 'В': 'B', 'Е': 'E', 'К': 'K', 'М': 'M',
  'Н': 'H', 'О': 'O', 'Р': 'P', 'С': 'C', 'Т': 'T',
  'У': 'Y', 'Х': 'X',
  'Ѕ': 'S', 'І': 'I', 'Ј': 'J', 'Ѵ': 'V',
  // Cyrillic lowercase
  'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c',
  'у': 'y', 'х': 'x',
  'ѕ': 's', 'і': 'i', 'ј': 'j',
  // Greek uppercase
  'Α': 'A', 'Β': 'B', 'Ε': 'E', 'Ζ': 'Z', 'Η': 'H',
  'Ι': 'I', 'Κ': 'K', 'Μ': 'M', 'Ν': 'N', 'Ο': 'O',
  'Ρ': 'P', 'Τ': 'T', 'Υ': 'Y', 'Χ': 'X',
}

// Loose — visual neighbours, not identicals; may normalize legitimate
// Greek text into a Latin-keyword match. Prune individually if reports
// come in from Greek-language instances.
const LOOSE_CONFUSABLES: Record<string, string> = {
  'α': 'a', 'ο': 'o', 'ν': 'v', 'ρ': 'p', 'τ': 't',
  'υ': 'u', 'ι': 'i', 'κ': 'k', 'ϲ': 'c', 'γ': 'y',
}

// Vietnamese đ/Đ is a distinct base letter, not a combining accent, so
// NFKD won't decompose it to "d" — fold manually so accented/unaccented
// spellings normalize the same.
const VIETNAMESE_STROKE: Record<string, string> = { 'đ': 'd', 'Đ': 'D' }

const CONFUSABLES: Record<string, string> = { ...STRICT_CONFUSABLES, ...LOOSE_CONFUSABLES, ...VIETNAMESE_STROKE }

// Escape character-class metas so a future key like '-' or ']' can't
// produce a malformed regex.
const CONFUSABLE_RE = new RegExp(
  `[${Object.keys(CONFUSABLES).map((c) => c.replace(/[\]\\^-]/g, '\\$&')).join('')}]`,
  'g',
)

// Strip evasion noise (zero-width chars, ligatures, accents, lookalikes)
// but preserve case, for callers inspecting case (e.g. all-caps
// detection). Prefer normalizeForMatching for keyword matching.
export function normalizeKeepCase(text: string | null | undefined): string {
  if (!text) return ''
  return text
    .replace(ZERO_WIDTH_RE, '')
    // NFKD folds math/script alphabets, fullwidth, ligatures, AND
    // decomposes accents into base + combining marks in one pass.
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(CONFUSABLE_RE, (c) => CONFUSABLES[c] ?? c)
}

// Normalize for keyword/pattern matching so evasion tricks don't bypass
// filters: zero-width chars, NFKD, combining-mark stripping,
// Cyrillic/Greek lookalikes, then lowercase.
//
// Matching only — don't use for storing/displaying account text; the
// original characters carry real signal for the human reviewer.
export function normalizeForMatching(text: string | null | undefined): string {
  return normalizeKeepCase(text).toLowerCase()
}

// ── Decorative-script detection ──────────────────────────────────────────
// Spammers (and some real users) render names/bios in stylized Unicode
// "fonts": math alphanumerics (𝓯𝓪𝓷𝓬𝔂), fullwidth (ｆａｎｃｙ), circled
// (Ⓕⓐⓝⓒⓨ), small caps (ꜰᴀɴᴄʏ), or Canadian-syllabics aesthetic fonts.
// normalizeForMatching already folds the foldable ones; this measures how
// *much* of a string is such substitutes vs plain letters, as its own signal.

// Foldable styled-letter blocks: every code point is a stylized stand-in
// for an ASCII letter/digit. Regional indicators are excluded from the
// enclosed-alphanumeric-supplement range so flag emoji (🇺🇸) don't count.
const STYLED_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x2070, 0x209F],   // superscripts and subscripts
  [0x2460, 0x24FF],   // enclosed alphanumerics (circled / parenthesized)
  [0xFF10, 0xFF19],   // fullwidth digits
  [0xFF21, 0xFF3A],   // fullwidth uppercase A–Z
  [0xFF41, 0xFF5A],   // fullwidth lowercase a–z
  [0x1D400, 0x1D7FF], // mathematical alphanumeric symbols
  [0x1F100, 0x1F1E5], // enclosed alphanumeric supplement (stops before regional indicators)
]

// Look-alike letters NFKD does NOT fold: Latin small capitals (scattered
// across IPA/Phonetic Extensions and Latin Extended-D) and Canadian
// Aboriginal Syllabics, borrowed as faux-Latin (ᗩᗷᑕ). Syllabics also match
// genuine Inuktitut/Cree text, rare enough that the signal stays opt-in.
const SMALL_CAPS = new Set('ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘʀꜱᴛᴜᴠᴡʏᴢ')
const SYLLABICS_LO = 0x1400
const SYLLABICS_HI = 0x167F

// Letterlike Symbols fills the "holes" in the math-alphanumeric block:
// script/fraktur/double-struck letters (ℱℛℰℰ, ℍℰℒℒℴ) reserved out of
// U+1D400+, so a fancy-font word can be built entirely here. Only counts
// code points folding to a *single* ASCII letter, excluding non-letter
// symbols (™, №, ℠, Ω) in the same block.
const LETTERLIKE_LO = 0x2100
const LETTERLIKE_HI = 0x214F
function letterlikeFoldsToLetter(ch: string): boolean {
  const folded = ch.normalize('NFKD').replace(/\p{M}+/gu, '')
  return folded.length === 1 && /[A-Za-z]/.test(folded)
}

// True when `ch` is a stylized/look-alike stand-in for a plain letter (see above).
export function isDecorativeLetter(ch: string): boolean {
  const cp = ch.codePointAt(0)
  if (cp === undefined) return false
  if (SMALL_CAPS.has(ch)) return true
  if (cp >= SYLLABICS_LO && cp <= SYLLABICS_HI) return true
  if (cp >= LETTERLIKE_LO && cp <= LETTERLIKE_HI) return letterlikeFoldsToLetter(ch)
  for (const [lo, hi] of STYLED_RANGES) if (cp >= lo && cp <= hi) return true
  return false
}

export interface DecorativeStats {
  decorative: number  // count of decorative letter substitutes
  total: number       // decorative + plain/other-script letters (the denominator)
  ratio: number       // decorative / total, or 0 when total is 0
  samples: string[]   // up to 4 distinct decorative chars seen, for the reason text
}

// Ratio of decorative letter substitutes among all letters in `text`.
// Whitespace, punctuation, plain ASCII digits, emoji and combining marks
// are ignored (not counted in `total`), so they neither trigger nor
// dilute the ratio. Genuine non-Latin scripts (Cyrillic, Greek, CJK, …)
// count toward `total` but never as decorative, so a native-script bio
// scores 0.
export function decorativeScriptStats(text: string | null | undefined): DecorativeStats {
  if (!text) return { decorative: 0, total: 0, ratio: 0, samples: [] }
  let decorative = 0
  let total = 0
  const seen = new Set<string>()
  for (const ch of text) {
    if (isDecorativeLetter(ch)) {
      decorative++
      total++
      if (seen.size < 4) seen.add(ch)
    } else if (/\p{L}/u.test(ch)) {
      total++
    }
  }
  return { decorative, total, ratio: total > 0 ? decorative / total : 0, samples: [...seen] }
}

// Minimum letters before the decorative ratio is meaningful — below this
// the signal never fires regardless of ratio. Scoring cutoffs live in the
// configurable DecorativeBand list.
export const DECORATIVE_MIN_LETTERS = 4

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Builds a case-insensitive alternation matching any of `words` literally.
// wordBoundary=true (the default) requires \b around the whole
// alternation; false allows mid-word matches ("deals" in "wholesaledeals").
export function buildKeywordPattern(words: string[], wordBoundary: boolean): RegExp {
  const escaped = words.map(escapeRegex)
  return wordBoundary
    ? new RegExp(`\\b(${escaped.join('|')})\\b`, 'gi')
    : new RegExp(escaped.join('|'), 'gi')
}

export interface DualMatcher {
  // Requires a /g-flagged pattern (else String.match only returns the
  // first hit). Union of matches from both passes; `homoglyph` is true
  // when a match was only found via normalization.
  match(pattern: RegExp): { matches: string[]; homoglyph: boolean }
  // Boolean variant, safe with or without /g.
  test(pattern: RegExp): { matched: boolean; homoglyph: boolean }
  // Same union-of-both-passes semantics as match(), for RE2-compiled
  // patterns (regex-mode custom keyword groups). Kept as a separate method
  // rather than widening match()'s type so the native-RegExp path (used
  // everywhere else) is untouched.
  matchRe2(pattern: import('re2js').RE2JS): { matches: string[]; homoglyph: boolean }
}

// Shared by match() and matchRe2(): buckets `simpleMatches`, then walks
// `normalizedMatches` consuming from each bucket. Anything left over is a
// homoglyph-induced match the simple pass missed.
function unionMatches(simpleMatches: string[], normalizedMatches: string[]): { matches: string[]; homoglyph: boolean } {
  const counts = new Map<string, number>()
  for (const m of simpleMatches) counts.set(m, (counts.get(m) ?? 0) + 1)
  const homoglyphAdds: string[] = []
  for (const m of normalizedMatches) {
    const remaining = counts.get(m) ?? 0
    if (remaining > 0) counts.set(m, remaining - 1)
    else homoglyphAdds.push(m)
  }
  return { matches: [...simpleMatches, ...homoglyphAdds], homoglyph: homoglyphAdds.length > 0 }
}

// Runs each pattern against BOTH the simple-lowercased and
// homoglyph-normalized text, returning the union. Catches homoglyph
// evasion ("víаgra" → "viagra") without breaking native Cyrillic/Greek
// text. Normalization runs once when the matcher is built. When
// homoglyphMatchingEnabled is false, homoglyph: true is never returned.
export function makeDualMatcher(rawText: string, { homoglyphMatchingEnabled = true }: { homoglyphMatchingEnabled?: boolean } = {}): DualMatcher {
  const simple = rawText.toLowerCase()
  const normalized = homoglyphMatchingEnabled ? normalizeForMatching(rawText) : simple
  return {
    match(pattern) {
      if (!pattern.global) throw new Error(`makeDualMatcher.match() requires a /g-flagged pattern, got: ${pattern}`)
      // Both texts are already lowercased; the match arrays are too.
      return unionMatches(simple.match(pattern) ?? [], normalized.match(pattern) ?? [])
    },
    test(pattern) {
      // String.match() is /g-safe (does not mutate pattern.lastIndex like
      // RegExp.test() does), so callers can pass either flag set without
      // worrying about state leaking between the two calls.
      if (simple.match(pattern) !== null) return { matched: true, homoglyph: false }
      const normHit = normalized.match(pattern) !== null
      return { matched: normHit, homoglyph: normHit }
    },
    matchRe2(pattern) {
      const simpleMatches = [...pattern.matchAll(simple)].map((m) => m[0])
      const normalizedMatches = [...pattern.matchAll(normalized)].map((m) => m[0])
      return unionMatches(simpleMatches, normalizedMatches)
    },
  }
}
