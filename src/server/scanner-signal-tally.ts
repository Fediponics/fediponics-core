import type { ScoredSignal } from '../shared/scanner-action-types.js'
import type { SignalKey } from '../shared/scanner-signal-labels.js'

export interface SignalScore { score: number; reasons: string[]; signals: ScoredSignal[] }

export type SignalTally = ReturnType<typeof createSignalTally>

// Keeps a scorer's total, reason lines and signal entries in step, so a fired
// signal can't add points without also being recorded.
export function createSignalTally() {
  const result: SignalScore = { score: 0, reasons: [], signals: [] }
  return {
    result,
    add(key: SignalKey, pts: number, reason: string, detail?: string): void {
      result.score += pts
      result.signals.push({ key, score: pts, detail })
      result.reasons.push(reason)
    },
    // A reason line that carries no points.
    note(reason: string): void {
      result.reasons.push(reason)
    },
    // Another scorer's whole result, appended in order.
    merge(other: SignalScore): void {
      result.score += other.score
      result.reasons.push(...other.reasons)
      result.signals.push(...other.signals)
    },
  }
}
