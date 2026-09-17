// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
// Unit-testing the core implementation specifically — intentionally bypasses
// the saas_else_core alias used by app code (which would pull in the SaaS override).
// eslint-disable-next-line seam/use-alias-for-overridden
import FooterLinks from './FooterLinks.tsx'

describe('FooterLinks (OSS default)', () => {
  it('renders nothing regardless of props', () => {
    const { container } = render(<FooterLinks onHello={vi.fn()} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing without onHello', () => {
    const { container } = render(<FooterLinks />)
    expect(container).toBeEmptyDOMElement()
  })
})
