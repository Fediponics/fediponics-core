import { describe, it, expect } from 'vitest'
import { SIGNAL_LABELS, reasonToLegacySignal } from './scanner-signal-labels.js'

describe('reasonToLegacySignal', () => {
  const cases: Array<[string, string, number]> = [
    // [reason, expected key, expected score]
    ['Reason given on a signup with no reason field (registrations: open) (+30)', 'inviteRequestNoField', 30],
    ['Disposable email provider: vtx.pbhak.dev (+10)', 'disposableLocal', 10],
    ['Email domain has no DMARC policy: a.com (+5)', 'dmarcMissing', 5],
    ['Email domain has no MX records (cannot receive email): a.com (+30)', 'noMx', 30],
    ['Email domain SPF allows all senders (+all / ?all): a.com (+5)', 'spfPermissive', 5],
    ['Email domain has 2 subdomains (+50)', 'subdomain', 50],
    ['Email has a Gravatar (real-person signal) (-2)', 'gravatar', -2],
    // avatar variants both collapse to one key
    ['No profile picture after 24+ hours (+10)', 'noAvatar', 10],
    ['No profile picture after 20+ min (+5)', 'noAvatar', 5],
    // count-bearing reasons collapse regardless of the number
    ['Following 40 accounts within first hour of registration (+30)', 'followingFast', 30],
    ['Following 999 accounts within first 24 hours (+22)', 'followingFast', 22],
    ['3 profile links added within 1 min of account creation (+45)', 'earlyLinks', 45],
    ['Very high post rate: 12.3 posts/hr (+18)', 'postRate', 18],
    ['15 posts within first hour of registration (+25)', 'postRate', 25],
    ['Display name has excessive emoji (7) (+12)', 'displayNameEmoji', 12],
    // keyword commercial vs custom
    ['Profile/post contains English commercial keywords x3: a, b (+20)', 'commercialKeyword', 20],
    ['Profile/post contains "scam terms" keywords x2: a, b (+14)', 'customKeyword', 14],
    // reasons with no (+N) suffix score 0
    ['Invited by previously actioned account (@spammer1)', 'inviteChain', 0],
    // cross-instance vs core batch disambiguation
    ['Identical invite request reused by 4 accounts in the last 7 days (+30)', 'crossInviteExact', 30],
    ['Identical invite request reused by 3 accounts in this scan batch (+20)', 'inviteRequestDuplicate', 20],
    ['Near-identical invite request to 2 other accounts in this scan batch (+10)', 'inviteRequestNearDuplicate', 10],
    // ip
    ['Signup IP is a known Tor exit node (+15)', 'torExit', 15],
    ['IP is associated with bot activity per AbuseIPDB (+35)', 'ipqsBot', 35],
    // cross-instance signal variants
    ['Near-identical invite request reused by 2 accounts in the last 7 days (+25)', 'crossInviteSkeleton', 25],
    ['Display name reused by 3 accounts in the last 7 days (+20)', 'crossDisplayName', 20],
    ['Bio text reused by 2 accounts in the last 7 days (+15)', 'crossBio', 15],
  ]

  for (const [reason, key, score] of cases) {
    it(`maps "${reason.slice(0, 48)}…" → ${key} (+${score})`, () => {
      const sig = reasonToLegacySignal(reason)
      expect(sig.key).toBe(key)
      expect(sig.score).toBe(score)
    })
  }

  it('every resolved key has a display label', () => {
    for (const [reason, key] of cases) {
      expect(SIGNAL_LABELS[key], `no label for ${key} (from "${reason}")`).toBeTruthy()
    }
  })

  it('falls back to score/tail-stripped text for an unrecognised reason', () => {
    const sig = reasonToLegacySignal('Action skipped — account was manually reinstated by an admin')
    expect(sig.key).toBe('Action skipped — account was manually reinstated by an admin')
    expect(sig.score).toBe(0)
  })

  it('preserves colon-without-space (does not truncate) in fallback', () => {
    // no rule matches; the fallback must not treat "3:xx" as a ": " tail
    const sig = reasonToLegacySignal('Totally unknown reason (3:xx here) (+7)')
    expect(sig.key).toBe('Totally unknown reason (3:xx here)')
    expect(sig.score).toBe(7)
  })

  it('strips colon-space tail in the fallback', () => {
    // "Unknown signal: specific text" — the ": specific text" part is variable data
    const sig = reasonToLegacySignal('Unknown signal: specific text (+12)')
    expect(sig.key).toBe('Unknown signal')
    expect(sig.score).toBe(12)
  })
})
