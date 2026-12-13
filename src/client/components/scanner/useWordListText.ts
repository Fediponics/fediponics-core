import { useState } from 'react'

const parseWords = (text: string) => text.split('\n').map((s) => s.trim()).filter(Boolean)

// A one-word-per-line textarea over a saved word list. The text keeps what's
// typed (blank lines, trailing spaces) while it still parses to the list, and
// follows the list when it changes from outside (a reload or reset).
export function useWordListText(words: readonly string[] | null) {
  const [text, setText] = useState(() => (words ?? []).join('\n'))
  const [followed, setFollowed] = useState(words)
  if (words !== followed) {
    setFollowed(words)
    const external = (words ?? []).join('\n')
    if (external !== parseWords(text).join('\n')) setText(external)
  }
  return [text, setText, parseWords] as const
}
