// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { useEffect } from 'react'
import { CursorPager } from './CursorPager.tsx'
import { useCursorPages } from '../lib/useCursorPages.ts'

// Each load reports a next cursor of `c<n+1>` until page 3.
function Harness({ load }: { load: (maxId?: string) => void }) {
  const pages = useCursorPages()
  const { setNextMaxId } = pages
  const loadPage = (maxId?: string) => {
    load(maxId)
    const n = maxId ? Number(maxId.slice(1)) : 0
    setNextMaxId(n < 2 ? `c${n + 1}` : null)
  }
  useEffect(() => { setNextMaxId('c1') }, [setNextMaxId])
  return <CursorPager pages={pages} load={loadPage} pageSize={20} count={20} loading={false} />
}

describe('CursorPager', () => {
  it('walks forward and back through cursors', () => {
    const load = vi.fn()
    render(<Harness load={load} />)
    expect(screen.getByText('1–20')).toBeInTheDocument()
    expect(screen.queryByText('« First')).not.toBeInTheDocument()

    fireEvent.click(screen.getByText('Next →'))
    expect(load).toHaveBeenLastCalledWith('c1')
    expect(screen.getByText('21–40')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Next →'))
    expect(load).toHaveBeenLastCalledWith('c2')
    expect(screen.getByText('Next →')).toBeDisabled()

    fireEvent.click(screen.getByText('← Previous'))
    expect(load).toHaveBeenLastCalledWith('c1')

    fireEvent.click(screen.getByText('« First'))
    expect(load).toHaveBeenLastCalledWith(undefined)
    expect(screen.getByText('← Previous')).toBeDisabled()
  })

  it('renders nothing when everything fits on one page', () => {
    function Single() {
      const pages = useCursorPages()
      return <CursorPager pages={pages} load={vi.fn()} pageSize={20} count={3} loading={false} />
    }
    const { container } = render(<Single />)
    expect(container).toBeEmptyDOMElement()
  })
})
