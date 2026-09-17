// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import InstanceChrome from './InstanceChrome.tsx'

describe('InstanceChrome', () => {
  it('always renders its children', () => {
    render(<InstanceChrome active={false} color={null} host={null}><p>child content</p></InstanceChrome>)
    expect(screen.getByText('child content')).toBeInTheDocument()
  })

  it('does not show a host label or colored border when inactive', () => {
    const { container } = render(<InstanceChrome active={false} color="#ff0000" host="test.social"><p>c</p></InstanceChrome>)
    expect(screen.queryByText('test.social')).not.toBeInTheDocument()
    expect(container.firstChild).not.toHaveClass('border-4')
  })

  it('does not show chrome when active but color is missing', () => {
    render(<InstanceChrome active={true} color={null} host="test.social"><p>c</p></InstanceChrome>)
    expect(screen.queryByText('test.social')).not.toBeInTheDocument()
  })

  it('does not show chrome when active but host is missing', () => {
    render(<InstanceChrome active={true} color="#ff0000" host={null}><p>c</p></InstanceChrome>)
    expect(screen.queryByText(/border-4/)).not.toBeInTheDocument()
  })

  it('shows the host label with the given color when active with color and host', () => {
    const { container } = render(<InstanceChrome active={true} color="#ff0000" host="test.social"><p>c</p></InstanceChrome>)
    expect(screen.getByText('test.social')).toBeInTheDocument()
    expect(container.firstChild).toHaveClass('border-4')
    expect((container.firstChild as HTMLElement).style.borderColor).toBe('rgb(255, 0, 0)')
  })
})
