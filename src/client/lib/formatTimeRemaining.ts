export function formatTimeRemaining(until: Date, now: number): string {
  const diff = Math.max(0, Math.floor((until.getTime() - now) / 1000))
  if (diff === 0) return 'shortly'
  if (diff < 60) return `in ${diff}s`
  return `in ${Math.floor(diff / 60)}m ${diff % 60}s`
}
