// Dynamic gate conditions on an onboarding post, evaluated against an
// account's stats right before it would send, so a post can wait for
// enough followers or a bio. Unmet conditions just leave it unclaimed
// for a re-check next tick — no extra retry state tracked here.

export const NUMERIC_CONDITION_FIELDS = ['followers_count', 'following_count', 'statuses_count', 'profile_fields_count'] as const
export const BOOLEAN_CONDITION_FIELDS = ['has_avatar', 'has_bio', 'has_header', 'has_display_name', 'is_bot', 'has_invite_request'] as const
export type NumericConditionField = typeof NUMERIC_CONDITION_FIELDS[number]
export type BooleanConditionField = typeof BOOLEAN_CONDITION_FIELDS[number]
export type ConditionField = NumericConditionField | BooleanConditionField

export const CONDITION_FIELDS: ConditionField[] = [...NUMERIC_CONDITION_FIELDS, ...BOOLEAN_CONDITION_FIELDS]

export const CONDITION_OPERATORS = ['>', '<', '>=', '<=', '=', '!='] as const
export type ConditionOperator = typeof CONDITION_OPERATORS[number]

export type ConditionMatch = 'all' | 'any'

// value is always numeric — boolean fields use 1/0 with operator fixed to
// '=' so a single comparator function handles every field.
export interface OnboardingCondition {
  field: ConditionField
  operator: ConditionOperator
  value: number
}

export const CONDITION_FIELD_LABEL: Record<ConditionField, string> = {
  followers_count: 'Followers',
  following_count: 'Following',
  statuses_count: 'Posts',
  profile_fields_count: 'Profile links',
  has_avatar: 'Has avatar',
  has_bio: 'Has bio',
  has_header: 'Has header image',
  has_display_name: 'Has display name',
  is_bot: 'Marked as bot',
  has_invite_request: 'Has invite request',
}

export function isBooleanConditionField(field: ConditionField): field is BooleanConditionField {
  return (BOOLEAN_CONDITION_FIELDS as readonly string[]).includes(field)
}

const CONDITION_FIELD_SET = new Set<string>(CONDITION_FIELDS)
const CONDITION_OPERATOR_SET = new Set<string>(CONDITION_OPERATORS)

// The one place a condition's shape is validated, at write time (routes)
// and read time (guarding a JSON column) — a single implementation means
// an invalid row can neither be written nor silently read back.
export function isValidOnboardingCondition(v: unknown): v is OnboardingCondition {
  if (typeof v !== 'object' || v === null) return false
  const c = v as Record<string, unknown>
  if (typeof c.field !== 'string' || !CONDITION_FIELD_SET.has(c.field)) return false
  if (typeof c.operator !== 'string' || !CONDITION_OPERATOR_SET.has(c.operator)) return false
  if (typeof c.value !== 'number' || !Number.isFinite(c.value)) return false
  if (isBooleanConditionField(c.field as ConditionField)) {
    return c.operator === '=' && (c.value === 0 || c.value === 1)
  }
  return Number.isInteger(c.value) && c.value >= 0
}

// Stats the scanner extracts from a Mastodon account before evaluating —
// booleans as 1/0 to match how conditions store their comparison value.
export interface ConditionStats {
  followers_count: number
  following_count: number
  statuses_count: number
  profile_fields_count: number
  has_avatar: number
  has_bio: number
  has_header: number
  has_display_name: number
  is_bot: number
  has_invite_request: number
}

function evaluateCondition(condition: OnboardingCondition, stats: ConditionStats): boolean {
  const actual = stats[condition.field]
  switch (condition.operator) {
    case '>': return actual > condition.value
    case '<': return actual < condition.value
    case '>=': return actual >= condition.value
    case '<=': return actual <= condition.value
    case '=': return actual === condition.value
    case '!=': return actual !== condition.value
  }
}

// An empty condition list always passes — conditions are opt-in gating, not
// a requirement.
export function evaluateConditions(conditions: OnboardingCondition[], match: ConditionMatch, stats: ConditionStats): boolean {
  if (conditions.length === 0) return true
  return match === 'all'
    ? conditions.every((c) => evaluateCondition(c, stats))
    : conditions.some((c) => evaluateCondition(c, stats))
}
