import * as Sentry from '@sentry/node'
import { diffAndApplyIftasEntries, recordIftasRefresh, getActiveIftasEntries, type IftasListEntry } from './db/iftas.js'
import { parseIftasCsv } from './iftas-csv.js'
import { getIftasCatalogList } from './iftas-catalog.js'

const FETCH_TIMEOUT_MS = 20_000

export interface RefreshIftasListResult {
  added: IftasListEntry[]
  removed: IftasListEntry[]
}

// A curated IFTAS list should never legitimately shrink by half or more in a
// single refresh. That pattern instead means the fetch degraded silently:
// Google Sheets serving a permissions-error or "sign in" page, an emptied
// body, a transient outage, while still returning 200, which parseIftasCsv
// can't tell apart from a real, mostly-empty CSV. Committing that as a real
// diff would flood every subscribed instance's review queue with false
// retractions for domains that are still very much on the real list, and,
// worse, record it as a *successful* refresh with no error surfaced
// anywhere (recordIftasRefresh's error column would be NULL).
const MIN_PLAUSIBLE_FRACTION = 0.5

function assertPlausibleIftasFetch(existingCount: number, freshCount: number): void {
  if (existingCount === 0) return // nothing cached yet: even an empty result is a legitimate first read
  if (freshCount < existingCount * MIN_PLAUSIBLE_FRACTION) {
    throw new Error(
      `IFTAS list fetch looks broken, not curated: ${existingCount} domains cached, only ${freshCount} in this fetch. Refusing to apply this as a real diff.`
    )
  }
}

// Fetches one catalog list's CSV export, diffs it against the stored
// snapshot, and persists both the diff and a refresh-log entry. The URLs are
// our own hardcoded constants (not admin-supplied), so a plain fetch is fine
// here: unlike instance-supplied Mastodon URLs, there's no SSRF surface.
export async function refreshIftasList(listId: string): Promise<RefreshIftasListResult> {
  const list = getIftasCatalogList(listId)
  if (!list) throw new Error(`Unknown IFTAS list: ${listId}`)

  try {
    const res = await fetch(list.csvUrl, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    if (!res.ok) throw new Error(`IFTAS list fetch failed: ${res.status}`)
    const csvText = await res.text()
    const rows = parseIftasCsv(csvText)
    assertPlausibleIftasFetch(getActiveIftasEntries(listId).length, rows.length)
    const { added, removed } = diffAndApplyIftasEntries(listId, rows)
    recordIftasRefresh(listId, added.length, removed.length)
    return { added, removed }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    recordIftasRefresh(listId, 0, 0, message)
    Sentry.captureException(err)
    throw err
  }
}
