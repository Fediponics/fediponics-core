import { describe, expect, it } from 'vitest'
import { clearSamples, recordSample, sampleFor } from './samples.js'
import type { RuleCondition } from '../../shared/timeline-scan-rules.js'

const groups: RuleCondition[][] = [[{ field: 'text', operator: 'contains', value: 'Buy now' }]]
const stats = { posts_checked: 200, posts_matched: 1 }

describe('dry-run samples', () => {
  it('are found for the same conditions and scope only, for an hour', () => {
    recordSample('i1', 'all', groups, stats, 0)
    expect(sampleFor('i1', 'all', [[{ field: 'text', operator: 'contains', value: ' buy  NOW ' }]], 1000)).toEqual(stats)
    expect(sampleFor('i1', 'remote', groups, 1000)).toBeNull()
    expect(sampleFor('i2', 'all', groups, 1000)).toBeNull()
    expect(sampleFor('i1', 'all', [[{ field: 'text', operator: 'contains', value: 'other' }]], 1000)).toBeNull()
    expect(sampleFor('i1', 'all', groups, 60 * 60_000 + 1)).toBeNull()
  })

  it('keep the latest 20 per instance, and go with the instance', () => {
    for (let n = 0; n < 21; n++) recordSample('i3', 'all', [[{ field: 'text', operator: 'contains', value: `w${n}` }]], stats, n)
    expect(sampleFor('i3', 'all', [[{ field: 'text', operator: 'contains', value: 'w0' }]], 30)).toBeNull()
    expect(sampleFor('i3', 'all', [[{ field: 'text', operator: 'contains', value: 'w20' }]], 30)).toEqual(stats)
    clearSamples('i3')
    expect(sampleFor('i3', 'all', [[{ field: 'text', operator: 'contains', value: 'w20' }]], 30)).toBeNull()
  })
})
