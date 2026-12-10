export class InvalidIdError extends Error {
  constructor() { super('Invalid ID') }
}

// A Mastodon id for interpolating into an upstream path: numeric, or a fork's
// alphanumeric flake id. A denylist of separators missed dot segments —
// "/api/v1/statuses/.." is normalised to "/api/v1/" by URL parsing.
export function safeMastodonId(id: string | string[]): string {
  const s = Array.isArray(id) ? id[0] : id
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(s)) throw new InvalidIdError()
  return s
}

// Parses a positive-integer id route param; null for anything else.
export function validId(param: string | string[]): number | null {
  if (Array.isArray(param)) return null
  const id = Number(param)
  return Number.isInteger(id) && id > 0 ? id : null
}
