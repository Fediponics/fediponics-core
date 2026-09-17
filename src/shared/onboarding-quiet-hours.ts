// Pure quiet-hours check, shared so the server (send gate) and client (status
// hint) agree. start/end are hour-of-day integers [0,23] interpreted in `tz`
// (IANA name; falls back to UTC on null or an invalid zone). The window is
// [start, end): inclusive of start, exclusive of end, and wraps past midnight
// when start > end (e.g. 22..7 covers 22,23,0..6). Returns false when either
// bound is null (feature disabled) or start === end (empty/degenerate window).
export function isWithinQuietHours(
  start: number | null,
  end: number | null,
  tz: string | null,
  now: Date = new Date(),
): boolean {
  if (start === null || end === null) return false
  if (!Number.isInteger(start) || !Number.isInteger(end)) return false
  if (start < 0 || start > 23 || end < 0 || end > 23) return false
  if (start === end) return false

  let hour: number
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz ?? 'UTC', hour: 'numeric', hour12: false }).formatToParts(now)
    const raw = parts.find((p) => p.type === 'hour')?.value ?? '0'
    // Intl can render midnight as "24" in some environments; normalize to 0.
    hour = parseInt(raw, 10) % 24
  } catch {
    hour = now.getUTCHours()
  }

  return start < end
    ? hour >= start && hour < end          // same-day window, e.g. 1..6
    : hour >= start || hour < end          // wraps midnight, e.g. 22..7
}
