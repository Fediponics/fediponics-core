// Format / zero-width characters used to break up keywords (e.g. v<ZWSP>iagra).
// Covers ZWSP/ZWNJ/ZWJ (U+200B-200D), word-joiner (U+2060), BOM (U+FEFF),
// Mongolian vowel separator (U+180E), soft hyphen (U+00AD), legacy bidi
// overrides (U+202A-202E), and modern bidi isolates (U+2066-2069).
const ZERO_WIDTH_RE = new RegExp(
  '[\\u200B-\\u200D\\u2060\\uFEFF\\u180E\\u00AD\\u202A-\\u202E\\u2066-\\u2069]',
  'g',
)

// Detection-only regex (narrower than ZERO_WIDTH_RE). Excludes:
//   ZWJ (U+200D) — legitimate in emoji ZWJ sequences (e.g. 👨‍👩‍👧‍👦)
//   ZWNJ (U+200C) — legitimate in Persian, Hindi, Bengali, etc.
//   LRM/RLM (U+200E/U+200F) — legitimate in mixed-script text
// What remains is overwhelmingly obfuscation/evasion in profile text.
export const INVISIBLE_CHARS_DETECT_RE = new RegExp(
  '[\\u200B\\u2060\\uFEFF\\u180E\\u00AD\\u202A-\\u202E\\u2066-\\u2069]',
  'g',
)

// Confusables: Cyrillic/Greek letters whose glyphs look like Latin letters.
// Hand-rolled subset of Unicode TR39. NFKD handles math/script alphabets and
// fullwidth, so we don't need entries for those here.

// Strict — high-confidence visual identicals in common fonts. Adding a strict
// entry should not produce false positives against legitimate text.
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

// Loose — visual neighbours rather than identicals. May normalize legitimate
// Greek text into something matching a Latin keyword. Prune individually if
// reports come in from instances serving Greek-language communities.
const LOOSE_CONFUSABLES: Record<string, string> = {
  'α': 'a', 'ο': 'o', 'ν': 'v', 'ρ': 'p', 'τ': 't',
  'υ': 'u', 'ι': 'i', 'κ': 'k', 'ϲ': 'c', 'γ': 'y',
}

const CONFUSABLES: Record<string, string> = { ...STRICT_CONFUSABLES, ...LOOSE_CONFUSABLES }

// Escape character-class metas so a future addition like '-' or ']' can't
// produce a malformed regex. Today's keys are letters, but this defends the
// boundary for whoever extends the map.
const CONFUSABLE_RE = new RegExp(
  `[${Object.keys(CONFUSABLES).map((c) => c.replace(/[\]\\^-]/g, '\\$&')).join('')}]`,
  'g',
)

// Strip evasion noise (zero-width chars, ligatures, accents, lookalikes) but
// preserve original case. Used when downstream logic needs to inspect case —
// e.g. all-caps detection. For keyword matching, prefer normalizeForMatching.
export function normalizeKeepCase(text: string | null | undefined): string {
  if (!text) return ''
  return text
    .replace(ZERO_WIDTH_RE, '')
    // NFKD = compatibility-decomposed: folds math/script alphabets, fullwidth,
    // ligatures, AND decomposes accented chars into base + combining marks in
    // one pass (equivalent to NFKC then NFD).
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(CONFUSABLE_RE, (c) => CONFUSABLES[c] ?? c)
}

// Normalize text for keyword/pattern matching so common evasion tricks don't
// bypass filters: zero-width chars, NFKD (math/script alphabets, ligatures,
// fullwidth, accent decomposition), combining-mark stripping, Cyrillic/Greek
// lookalikes, then lowercase.
//
// Used by keyword/regex matching only — do not use for storing or displaying
// account text; the original characters carry real signal for the human reviewer.
export function normalizeForMatching(text: string | null | undefined): string {
  return normalizeKeepCase(text).toLowerCase()
}

export interface DualMatcher {
  // Requires a /g-flagged pattern. Returns a union of matches from both passes;
  // `homoglyph` is true when at least one match was only found via normalization.
  // Without /g, String.match() returns only the first hit, so counts will be off.
  match(pattern: RegExp): { matches: string[]; homoglyph: boolean }
  // Boolean variant. Safe with or without /g (uses String.match, which does not
  // mutate RegExp.lastIndex). `homoglyph` is true when only the normalized pass matched.
  test(pattern: RegExp): { matched: boolean; homoglyph: boolean }
}

// Build a matcher that runs each pattern against BOTH the simple-lowercased and
// the homoglyph-normalized form of the same text, returning the union. This
// catches homoglyph evasion ("víаgra" → "viagra") without breaking matches in
// native Cyrillic/Greek text (e.g. Russian keyword lists against Russian bios).
// Normalization runs once when the matcher is built so many patterns against
// the same text are cheap.
// When homoglyphEnabled is false the normalized form is skipped — both passes
// use the simple-lowercased text, so homoglyph: true is never returned.
export function makeDualMatcher(rawText: string, { homoglyphMatchingEnabled = true }: { homoglyphMatchingEnabled?: boolean } = {}): DualMatcher {
  const simple = rawText.toLowerCase()
  const normalized = homoglyphMatchingEnabled ? normalizeForMatching(rawText) : simple
  return {
    match(pattern) {
      if (!pattern.global) throw new Error(`makeDualMatcher.match() requires a /g-flagged pattern, got: ${pattern}`)
      const simpleMatches = simple.match(pattern) ?? []
      const normalizedMatches = normalized.match(pattern) ?? []
      // Both texts are already lowercased; the match arrays are too.
      // Bucket simple matches by string, then walk normalized matches and
      // consume from each bucket. Anything that can't be consumed is a
      // homoglyph-induced match the simple pass missed.
      const counts = new Map<string, number>()
      for (const m of simpleMatches) counts.set(m, (counts.get(m) ?? 0) + 1)
      const homoglyphAdds: string[] = []
      for (const m of normalizedMatches) {
        const remaining = counts.get(m) ?? 0
        if (remaining > 0) counts.set(m, remaining - 1)
        else homoglyphAdds.push(m)
      }
      return { matches: [...simpleMatches, ...homoglyphAdds], homoglyph: homoglyphAdds.length > 0 }
    },
    test(pattern) {
      // String.match() is /g-safe (does not mutate pattern.lastIndex like
      // RegExp.test() does), so callers can pass either flag set without
      // worrying about state leaking between the two calls.
      if (simple.match(pattern) !== null) return { matched: true, homoglyph: false }
      const normHit = normalized.match(pattern) !== null
      return { matched: normHit, homoglyph: normHit }
    },
  }
}
