import { describe, expect, it } from 'vitest'
import { fillWarningVariables, unfilledVariables } from './warningVariables.ts'

describe('fillWarningVariables', () => {
  it('fills every variable from a report', () => {
    const text = 'Hi {display_name} ({username}) on {instance}. Reported for {report_category}:\n{rules}'
    expect(fillWarningVariables(text, {
      acct: 'alice@remote.example',
      displayName: 'Alice',
      instance: 'mastodon.example',
      rules: ['No spam', 'Be kind'],
      reportCategory: 'violation',
    })).toBe('Hi Alice (@alice@remote.example) on mastodon.example. Reported for breaking the server rules:\n- No spam\n- Be kind')
  })

  it('falls back to the handle for an empty display name', () => {
    expect(fillWarningVariables('{display_name}', { acct: '@bob', displayName: '  ' })).toBe('@bob')
  })

  it('leaves unknown and unavailable variables as written', () => {
    expect(fillWarningVariables('{rules} {report_category} {nope}', { acct: 'bob', rules: [] })).toBe('{rules} {report_category} {nope}')
  })

  it('ignores Object.prototype names', () => {
    expect(fillWarningVariables('{constructor} {toString}', { acct: 'bob' })).toBe('{constructor} {toString}')
    expect(fillWarningVariables('{report_category}', { acct: 'bob', reportCategory: 'constructor' })).toBe('constructor')
  })
})

describe('unfilledVariables', () => {
  it('lists known variables left in the text, once each', () => {
    expect(unfilledVariables('{rules} {rules} {nope} {username}')).toEqual(['rules', 'username'])
  })
})
