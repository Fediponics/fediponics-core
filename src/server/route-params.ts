// Parses a positive-integer id route param; null for anything else.
export function validId(param: string | string[]): number | null {
  if (Array.isArray(param)) return null
  const id = Number(param)
  return Number.isInteger(id) && id > 0 ? id : null
}
