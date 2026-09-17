import { describe, it, expect } from 'vitest'
import {
  evaluateConditions, isBooleanConditionField, BOOLEAN_CONDITION_FIELDS, NUMERIC_CONDITION_FIELDS,
  type ConditionStats, type OnboardingCondition,
} from './onboarding-conditions.js'

const baseStats: ConditionStats = {
  followers_count: 10, following_count: 5, statuses_count: 3, profile_fields_count: 2,
  has_avatar: 1, has_bio: 0, has_header: 1, has_display_name: 1, is_bot: 0, has_invite_request: 0,
}

describe('isBooleanConditionField', () => {
  it.each(BOOLEAN_CONDITION_FIELDS)('identifies %s as a boolean field', (field) => {
    expect(isBooleanConditionField(field)).toBe(true)
  })
  it.each(NUMERIC_CONDITION_FIELDS)('identifies %s as non-boolean', (field) => {
    expect(isBooleanConditionField(field)).toBe(false)
  })
})

describe('evaluateConditions', () => {
  it('passes with no conditions', () => {
    expect(evaluateConditions([], 'all', baseStats)).toBe(true)
  })

  it.each([
    ['>', 5, true], ['>', 10, false], ['<', 20, true], ['<', 10, false],
    ['>=', 10, true], ['>=', 11, false], ['<=', 10, true], ['<=', 9, false],
    ['=', 10, true], ['=', 9, false], ['!=', 9, true], ['!=', 10, false],
  ] as const)('followers_count %s %d against 10 followers → %s', (operator, value, expected) => {
    const conditions: OnboardingCondition[] = [{ field: 'followers_count', operator, value }]
    expect(evaluateConditions(conditions, 'all', baseStats)).toBe(expected)
  })

  it('evaluates boolean fields via value 1/0 with operator "="', () => {
    expect(evaluateConditions([{ field: 'has_avatar', operator: '=', value: 1 }], 'all', baseStats)).toBe(true)
    expect(evaluateConditions([{ field: 'has_avatar', operator: '=', value: 0 }], 'all', baseStats)).toBe(false)
    expect(evaluateConditions([{ field: 'has_bio', operator: '=', value: 0 }], 'all', baseStats)).toBe(true)
  })

  it('evaluates profile_fields_count as a numeric field', () => {
    expect(evaluateConditions([{ field: 'profile_fields_count', operator: '>=', value: 2 }], 'all', baseStats)).toBe(true)
    expect(evaluateConditions([{ field: 'profile_fields_count', operator: '>', value: 2 }], 'all', baseStats)).toBe(false)
  })

  it('evaluates has_header, has_display_name, is_bot, and has_invite_request', () => {
    expect(evaluateConditions([{ field: 'has_header', operator: '=', value: 1 }], 'all', baseStats)).toBe(true)
    expect(evaluateConditions([{ field: 'has_display_name', operator: '=', value: 1 }], 'all', baseStats)).toBe(true)
    expect(evaluateConditions([{ field: 'is_bot', operator: '=', value: 0 }], 'all', baseStats)).toBe(true)
    expect(evaluateConditions([{ field: 'has_invite_request', operator: '=', value: 1 }], 'all', baseStats)).toBe(false)
  })

  it('"all" requires every condition to pass', () => {
    const conditions: OnboardingCondition[] = [
      { field: 'followers_count', operator: '>', value: 5 },
      { field: 'following_count', operator: '>', value: 100 },
    ]
    expect(evaluateConditions(conditions, 'all', baseStats)).toBe(false)
  })

  it('"any" passes if at least one condition passes', () => {
    const conditions: OnboardingCondition[] = [
      { field: 'followers_count', operator: '>', value: 5 },
      { field: 'following_count', operator: '>', value: 100 },
    ]
    expect(evaluateConditions(conditions, 'any', baseStats)).toBe(true)
  })

  it('"any" fails if every condition fails', () => {
    const conditions: OnboardingCondition[] = [
      { field: 'followers_count', operator: '>', value: 100 },
      { field: 'following_count', operator: '>', value: 100 },
    ]
    expect(evaluateConditions(conditions, 'any', baseStats)).toBe(false)
  })
})
