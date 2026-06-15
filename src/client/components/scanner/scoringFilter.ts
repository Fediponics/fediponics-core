export interface HighlightPart {
  text: string
  highlighted: boolean
}

export function highlightParts(text: string, filter: string): HighlightPart[] {
  if (!filter || filter.length < 2) return [{ text, highlighted: false }]
  const q = filter.toLowerCase()
  const parts: HighlightPart[] = []
  let rest = text
  while (rest) {
    const idx = rest.toLowerCase().indexOf(q)
    if (idx === -1) { parts.push({ text: rest, highlighted: false }); break }
    if (idx > 0) parts.push({ text: rest.slice(0, idx), highlighted: false })
    parts.push({ text: rest.slice(idx, idx + filter.length), highlighted: true })
    rest = rest.slice(idx + filter.length)
  }
  return parts
}

export function sectionMatchesFilter(
  title: string,
  signals: ReadonlyArray<{ label: string; desc?: string }>,
  filter: string,
): boolean {
  const q = filter.trim().toLowerCase()
  if (q.length < 2) return false
  return title.toLowerCase().includes(q) ||
    signals.some(s => s.label.toLowerCase().includes(q) || (s.desc ?? '').toLowerCase().includes(q))
}
