import { timingSafeEqual } from 'node:crypto'

// Constant-time string comparison for signatures; false on a length mismatch
// instead of timingSafeEqual's throw.
export function safeEqual(given: string, expected: string): boolean {
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}
