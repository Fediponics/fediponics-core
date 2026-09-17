// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
// Unit-testing the core implementation specifically — intentionally bypasses
// the saas_else_core alias used by app code (which would pull in the SaaS override).
// eslint-disable-next-line seam/use-alias-for-overridden
import AdminLinks from './AdminLinks.tsx'

describe('AdminLinks (OSS default)', () => {
  it('renders nothing', () => {
    const { container } = render(<AdminLinks onClose={() => {}} />)
    expect(container).toBeEmptyDOMElement()
  })
})
