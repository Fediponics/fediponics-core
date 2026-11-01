// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { useEffect } from 'react'
import { render, act, cleanup } from '@testing-library/react'
import { MemoryRouter, useNavigate, type NavigateFunction } from 'react-router-dom'
import UpdateOnNavigate from './UpdateOnNavigate.tsx'

let navigate: NavigateFunction
function CaptureNavigate({ onReady }: { onReady: (navigate: NavigateFunction) => void }) {
  const nav = useNavigate()
  useEffect(() => onReady(nav), [nav, onReady])
  return null
}

function renderAt(path: string) {
  const onNavigate = vi.fn()
  render(
    <MemoryRouter initialEntries={[path]}>
      <CaptureNavigate onReady={n => { navigate = n }} />
      <UpdateOnNavigate onNavigate={onNavigate} />
    </MemoryRouter>,
  )
  return onNavigate
}

describe('UpdateOnNavigate', () => {
  afterEach(cleanup)

  it('does not fire for the page it mounted on', () => {
    expect(renderAt('/a')).not.toHaveBeenCalled()
  })

  it('fires on the next page change', () => {
    const onNavigate = renderAt('/a')
    act(() => { navigate('/b') })
    expect(onNavigate).toHaveBeenCalledTimes(1)
  })

  it('ignores redirects', () => {
    const onNavigate = renderAt('/a')
    act(() => { navigate('/login', { replace: true }) })
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it('fires when heading back to the page it mounted on', () => {
    const onNavigate = renderAt('/a')
    act(() => { navigate('/b', { replace: true }) })
    act(() => { navigate('/a') })
    expect(onNavigate).toHaveBeenCalledTimes(1)
  })

  it('ignores a query-only change on the same page', () => {
    const onNavigate = renderAt('/a')
    act(() => { navigate('/a?tab=2') })
    expect(onNavigate).not.toHaveBeenCalled()
  })
})
