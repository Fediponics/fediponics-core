export function countryFlag(code: string): string {
  if (!/^[A-Z]{2}$/.test(code)) return ''
  return [...code].map((c) => String.fromCodePoint(0x1F1E6 + c.charCodeAt(0) - 65)).join('')
}
