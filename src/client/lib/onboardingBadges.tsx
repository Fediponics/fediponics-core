// Shared read-only display bits for onboarding posts and their send history
// (OnboardingTab.tsx's post list, OnboardingActivityTab.tsx's send history) —
// one implementation so the two views can't drift apart on formatting.
import { CONDITION_FIELD_LABEL, isBooleanConditionField, type ConditionMatch, type OnboardingCondition } from '../../shared/onboarding-conditions.ts'

export type DelayUnit = 'minutes' | 'hours' | 'days'

export function splitDelay(totalMinutes: number): { value: number; unit: DelayUnit } {
  if (totalMinutes !== 0 && totalMinutes % 1440 === 0) return { value: totalMinutes / 1440, unit: 'days' }
  if (totalMinutes !== 0 && totalMinutes % 60 === 0) return { value: totalMinutes / 60, unit: 'hours' }
  return { value: totalMinutes, unit: 'minutes' }
}

export function formatDelay(totalMinutes: number): string {
  if (totalMinutes === 0) return 'Immediately'
  const { value, unit } = splitDelay(totalMinutes)
  return `${value} ${unit === 'minutes' && value === 1 ? 'minute' : unit === 'hours' && value === 1 ? 'hour' : unit === 'days' && value === 1 ? 'day' : unit} after joining`
}

// Compact single-line rendering of one condition, e.g. "Followers > 5" or
// "Has avatar: Yes".
export function formatCondition(c: OnboardingCondition): string {
  if (isBooleanConditionField(c.field)) {
    return `${CONDITION_FIELD_LABEL[c.field]}: ${c.value === 1 ? 'Yes' : 'No'}`
  }
  return `${CONDITION_FIELD_LABEL[c.field]} ${c.operator} ${c.value}`
}

export function DelayBadge({ minutes }: { minutes: number }) {
  return <span className="text-xs px-1.5 py-0.5 rounded bg-gray-100 text-gray-600">{formatDelay(minutes)}</span>
}

export function ConditionsBadge({ conditions, match }: { conditions: OnboardingCondition[]; match: ConditionMatch }) {
  if (conditions.length === 0) return null
  return (
    <span
      className="text-xs px-1.5 py-0.5 rounded bg-gray-100 text-gray-600"
      title={`Only sends when ${match === 'all' ? 'all' : 'any'} of these match`}
    >
      🔎 {conditions.map(formatCondition).join(match === 'all' ? ' AND ' : ' OR ')}
    </span>
  )
}

export function LanguageBadge({ targetLocale, excludedLocales }: { targetLocale: string | null; excludedLocales: string[] }) {
  if (targetLocale) {
    return <span className="text-xs px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-600">🌐 {targetLocale}</span>
  }
  if (excludedLocales.length > 0) {
    return (
      <span className="text-xs px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-600">
        🌐 excludes: {excludedLocales.join(', ')}
      </span>
    )
  }
  return null
}

// Coarse day/hour/minute duration, e.g. "2d", "3h", "5m" — for spans that can
// range from minutes to months, unlike formatTimeRemaining.ts's second-level
// precision (built for short-lived things like rate-limit resets).
function formatDuration(seconds: number): string {
  const days = Math.floor(seconds / 86400)
  if (days >= 1) return `${days}d`
  const hours = Math.floor(seconds / 3600)
  if (hours >= 1) return `${hours}h`
  const minutes = Math.max(1, Math.floor(seconds / 60))
  return `${minutes}m`
}

export type QueueEntryStatus = 'no_posts' | 'done' | 'due' | 'waiting'

// A signup stays queued until GC even after receiving everything due —
// this badge tells the admin whether something's still outstanding.
// 'due' can't say *why*, so its tooltip lists the possible causes.
export function QueueProgressBadge({ totalPosts, sentCount, status, nextDueAt, now }: {
  totalPosts: number; sentCount: number; status: QueueEntryStatus; nextDueAt: number | null; now: number
}) {
  const progress = `${sentCount}/${totalPosts}`
  if (status === 'no_posts') {
    return <span className="text-xs px-1.5 py-0.5 rounded bg-gray-100 text-gray-500">No posts configured</span>
  }
  if (status === 'done') {
    return <span className="text-xs px-1.5 py-0.5 rounded bg-green-50 text-green-700">✓ All sent ({progress})</span>
  }
  if (status === 'due') {
    const overdueBy = nextDueAt !== null && now > nextDueAt ? formatDuration(now - nextDueAt) : null
    return (
      <span
        className="text-xs px-1.5 py-0.5 rounded bg-amber-50 text-amber-700"
        title="Delay has elapsed but this hasn't sent yet — may be blocked by an unmet condition, wrong language, rate limit, or missing write access"
      >
        ⏳ Overdue{overdueBy ? ` by ${overdueBy}` : ''} ({progress})
      </span>
    )
  }
  const dueIn = nextDueAt !== null ? formatDuration(Math.max(0, nextDueAt - now)) : null
  return (
    <span className="text-xs px-1.5 py-0.5 rounded bg-gray-100 text-gray-600">
      Next in {dueIn} ({progress})
    </span>
  )
}
