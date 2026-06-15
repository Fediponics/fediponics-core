export const INSTANCE_COLOR_PALETTE: readonly string[] = [
  '#ef4444',
  '#f97316',
  '#fb923c',
  '#854d0e',
  '#f59e0b',
  '#eab308',
  '#84cc16',
  '#a3e635',
  '#15803d',
  '#22c55e',
  '#4ade80',
  '#10b981',
  '#14b8a6',
  '#2dd4bf',
  '#06b6d4',
  '#0ea5e9',
  '#38bdf8',
  '#3b82f6',
  '#6366f1',
  '#818cf8',
  '#8b5cf6',
  '#5b21b6',
  '#a855f7',
  '#c084fc',
  '#d946ef',
  '#be185d',
  '#ec4899',
  '#f472b6',
  '#f43f5e',
  '#fb7185',
]

function hashString(s: string): number {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0
  return h
}

export function defaultColorForInstance(instanceUrl: string): string {
  let host: string
  try { host = new URL(instanceUrl).hostname }
  catch { host = instanceUrl.toLowerCase() }
  return INSTANCE_COLOR_PALETTE[hashString(host) % INSTANCE_COLOR_PALETTE.length]
}

export function resolveInstanceColor(instanceUrl: string, stored: string | null | undefined): string {
  return stored ?? defaultColorForInstance(instanceUrl)
}

function relativeLuminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex)
  if (!m) return 0
  const n = parseInt(m[1], 16)
  const channels = [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff].map(v => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
}

export function contrastTextColor(hex: string): string {
  // Threshold sits above the WCAG-strict 0.179 because saturated blues/purples
  // (violet-500, purple-500, blue-500) hash just above 0.179 but perceptually
  // look dark — black text on them feels reversed. 0.30 keeps the contrast
  // ratio with white at >= 3:1 for everything below the threshold.
  return relativeLuminance(hex) > 0.30 ? '#111827' : '#ffffff'
}
