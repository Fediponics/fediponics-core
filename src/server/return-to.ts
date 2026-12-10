// A safe return_to is a same-origin path: single leading `/`, no scheme,
// no authority. Backslashes are rejected too (URL parsers normalize
// `/\evil.com` to `//evil.com`, cross-origin), as are control
// chars/whitespace some browsers strip before parsing.
export function isSafeReturnTo(path: string | null | undefined): path is string {
  if (typeof path !== 'string') return false
  if (path.length === 0 || path.length > 2048) return false
  if (!path.startsWith('/')) return false
  if (path.startsWith('//')) return false
  if (path.startsWith('/\\')) return false
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f\\]/.test(path)) return false
  return true
}
