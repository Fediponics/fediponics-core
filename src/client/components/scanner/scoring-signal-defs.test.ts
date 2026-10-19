import { describe, it, expect } from 'vitest'
import { SIGNAL_LABELS } from '../../../shared/scanner-signal-labels.ts'
import { registerScannerExtraSection } from '../../lib/scannerExtraSections.tsx'
import { ALL_STATIC_SIGS, SECTION_TITLES, IPQS_SIGS, signalFilterText, ipqsSigs } from './scoring-signal-defs.ts'

// Cross-instance checks are registered by the SaaS layer, not core.
const isCross = (key: string) => key.startsWith('cross')

describe('signalFilterText', () => {
  it('resolves every core scored-signal key to a filter query', () => {
    const unresolved = Object.keys(SIGNAL_LABELS).filter((k) => !isCross(k) && signalFilterText(k) === null)
    expect(unresolved).toEqual([])
  })

  it('only produces queries that match a real check or section title', () => {
    const known = new Set([...ALL_STATIC_SIGS, ...IPQS_SIGS].map((s) => s.label).concat(SECTION_TITLES))
    for (const key of Object.keys(SIGNAL_LABELS)) {
      const text = signalFilterText(key)
      if (text !== null) expect(known, key).toContain(text)
    }
  })

  it('returns null for an unknown key', () => {
    expect(signalFilterText('Action skipped')).toBeNull()
  })

  it('resolves a key through a registered extra section', () => {
    expect(signalFilterText('crossBio')).toBeNull()
    registerScannerExtraSection(() => null, {
      title: 'Cross Instance',
      signals: [{ label: 'Bio text reused', desc: '', signalKey: 'crossBio' }],
    })
    expect(signalFilterText('crossBio')).toBe('Bio text reused')
  })
})

describe('ipqsSigs', () => {
  it('drops IPQS-only checks and swaps wording for AbuseIPDB', () => {
    expect(ipqsSigs('ipqs')).toHaveLength(IPQS_SIGS.length)
    const abuse = ipqsSigs('abuseipdb')
    expect(abuse.map((s) => s.key)).toEqual(['ipqsIpFraudScore', 'ipqsIpRecentAbuse', 'ipqsCountry'])
    expect(abuse[0].desc).toContain('AbuseIPDB')
  })
})
