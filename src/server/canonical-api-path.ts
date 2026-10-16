// Express routing is case-insensitive and tolerates repeated slashes, so
// /api/ADMIN/reports or /api//onboarding/config still reach the gated
// handlers. Every gate matches against this form, or those spellings walk past it.
export function canonicalApiPath(path: string): string {
  return path.toLowerCase().replace(/\/{2,}/g, '/')
}
