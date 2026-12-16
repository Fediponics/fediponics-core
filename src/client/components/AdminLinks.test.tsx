// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import AdminLinks from './AdminLinks.tsx'

describe('AdminLinks (OSS default)', () => {
  it('renders nothing', () => {
    const { container } = render(<AdminLinks onClose={() => {}} />)
    expect(container).toBeEmptyDOMElement()
  })
})
