import type { CursorPages } from '../lib/useCursorPages.ts'

const BUTTON = 'px-3 py-1.5 bg-white border border-gray-200 rounded-lg text-sm text-gray-600 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed'

// First/Previous/Next bar for a useCursorPages list; hidden while loading or
// when everything fits on one page. `load` fetches the page for a cursor.
export function CursorPager({ pages, load, pageSize, count, loading, className = '' }: {
  pages: CursorPages
  load: (maxId?: string) => unknown
  pageSize: number
  count: number
  loading: boolean
  className?: string
}) {
  if (loading || (pages.page === 0 && !pages.nextMaxId)) return null
  const start = pages.page * pageSize + 1
  const goNext = () => {
    const cursor = pages.next()
    if (cursor) load(cursor)
  }
  return (
    <div className={`flex items-center justify-between ${className}`}>
      <div className="flex gap-2">
        {pages.page > 0 && <button onClick={() => load(pages.first())} className={BUTTON}>« First</button>}
        <button onClick={() => load(pages.prev())} disabled={pages.page === 0} className={BUTTON}>← Previous</button>
      </div>
      <span className="text-xs text-gray-400">
        {count > 0 ? `${start}–${start + count - 1}` : `Page ${pages.page + 1}`}
      </span>
      <button onClick={goNext} disabled={!pages.nextMaxId} className={BUTTON}>Next →</button>
    </div>
  )
}
