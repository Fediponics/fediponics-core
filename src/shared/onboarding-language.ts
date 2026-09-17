// Language targeting for an onboarding post — separate from the AND/OR-
// able conditions, since a language requirement should never be diluted
// by an "any" match against unrelated checks.
//
// target_locale scopes a post to one language. excluded_locales does the
// opposite: for a fallback post with no target_locale, skipping languages
// that already have their own dedicated post. Both can technically be set
// at once; if the target is also excluded, the post simply never sends.
export function passesLanguageGate(
  targetLocale: string | null, excludedLocales: string[], accountLocale: string | null | undefined,
): boolean {
  const locale = (accountLocale ?? '').trim().toLowerCase()
  if (targetLocale && locale !== targetLocale) return false
  if (excludedLocales.length > 0 && excludedLocales.includes(locale)) return false
  return true
}
