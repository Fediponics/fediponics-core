export function countryFlag(code: string): string {
  if (!/^[A-Z]{2}$/.test(code)) return ''
  return [...code].map((c) => String.fromCodePoint(0x1F1E6 + c.charCodeAt(0) - 65)).join('')
}

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' })

// Full English country name for a 2-letter ISO code, e.g. "US" -> "United States".
// Falls back to '' for codes Intl.DisplayNames doesn't recognize (e.g. bogus/reserved codes).
export function countryName(code: string): string {
  if (!/^[A-Z]{2}$/.test(code)) return ''
  try {
    return regionNames.of(code) ?? ''
  } catch {
    return ''
  }
}
