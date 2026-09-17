import { describe, it, expect } from 'vitest'
// Unit-testing the core implementation specifically — intentionally bypasses
// the saas_else_core alias used by app code (which would pull in the SaaS override).
// eslint-disable-next-line seam/use-alias-for-overridden
import { appTabs, footerTabs, renderAppTab } from './appTabs.tsx'

describe('appTabs (core/OSS defaults)', () => {
  it('has no operator tabs by default', () => {
    expect(appTabs).toEqual([])
  })

  it('has no footer tabs by default', () => {
    expect(footerTabs).toEqual([])
  })

  it('renderAppTab is a no-op that renders nothing', () => {
    expect(renderAppTab({
      activeTab: 'accounts',
      detailSegment: undefined,
      thirdSegment: undefined,
      auth: { authenticated: true },
    })).toBeNull()
  })
})
