import * as Sentry from '@sentry/node'

// A corrupt row should degrade to the empty default for that field, not
// 500 the whole request. Shared by every db module storing a
// JSON-array/object column so behavior can't drift between them.
export function safeJsonParse<T>(raw: unknown, validate: (v: unknown) => v is T, field: string): T | null {
  if (!raw) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw as string)
  } catch (e) {
    Sentry.captureException(e)
    return null
  }
  if (!validate(parsed)) {
    Sentry.captureException(new Error(`safeJsonParse: shape mismatch for field "${field}"`))
    return null
  }
  return parsed
}

// For a JSON object column.
export const isPlainRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

// Shared by every db module that safeJsonParses a string[] column
// (scanner-config.ts's *_custom fields, onboarding-posts.ts's excluded_locales).
export const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string')
