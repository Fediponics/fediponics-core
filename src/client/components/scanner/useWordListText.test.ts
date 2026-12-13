// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useWordListText } from './useWordListText.ts'

describe('useWordListText', () => {
  const render = (words: string[] | null) =>
    renderHook(({ words }) => useWordListText(words), { initialProps: { words } })

  it('starts from the list, one word per line', () => {
    expect(render(['a', 'b']).result.current[0]).toBe('a\nb')
    expect(render(null).result.current[0]).toBe('')
  })

  it("keeps what's typed while it still parses to the list, even as the list is re-created", () => {
    const { result, rerender } = render(['a'])
    act(() => result.current[1]('a\n'))
    // The parent commits each keystroke, so the same words arrive as a new array.
    rerender({ words: ['a'] })
    expect(result.current[0]).toBe('a\n')
  })

  it('follows a list changed from outside', () => {
    const { result, rerender } = render(['a'])
    act(() => result.current[1]('a\n'))
    rerender({ words: ['x', 'y'] })
    expect(result.current[0]).toBe('x\ny')
    rerender({ words: null })
    expect(result.current[0]).toBe('')
  })

  it('parses lines, trimming and dropping blanks', () => {
    const { result } = render([])
    expect(result.current[2](' a \n\n b')).toEqual(['a', 'b'])
  })
})
