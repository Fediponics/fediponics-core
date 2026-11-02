const DEFAULT_DATE_OPTS: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric' }
const DEFAULT_DATETIME_OPTS: Intl.DateTimeFormatOptions = {
  year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
}

// Locale is intentionally left to the browser (Intl's `undefined` locale) so
// dates render per-viewer (e.g. 9/12/2026 vs 12/9/2026) rather than a fixed one.
export function formatDate(date: Date, opts: Intl.DateTimeFormatOptions = DEFAULT_DATE_OPTS): string {
  return date.toLocaleDateString(undefined, opts)
}

export function formatUnixDate(unix: number | null): string {
  return unix ? formatDate(new Date(unix * 1000)) : '—'
}

export function formatDateTime(date: Date, opts: Intl.DateTimeFormatOptions = DEFAULT_DATETIME_OPTS): string {
  return date.toLocaleString(undefined, opts)
}
