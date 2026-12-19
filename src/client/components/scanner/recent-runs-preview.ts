// Example Recent runs for `pnpm dev`: add ?preview=runs (or runs-ok, runs-empty)
// to the Bot Scanner URL. Recent runs live in server memory, so there is no
// database row to seed. Loaded on demand, so builds leave it out.
import type { RecentScanRun } from '../../../shared/scanner-run-history.ts'

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString()
const scan = (m: number, checked: number, actioned = 0): RecentScanRun =>
  ({ at: minutesAgo(m), kind: 'recent', trigger: 'interval', ok: true, checked, actioned, error: null })

const healthy: RecentScanRun[] = [
  scan(2, 5), scan(7, 5),
  { at: minutesAgo(9), kind: 'handles', trigger: 'webhook', ok: true, checked: 1, actioned: 1, error: null },
  scan(12, 4), scan(17, 4),
  { at: minutesAgo(19), kind: 'recent', trigger: 'manual', ok: true, checked: 4, actioned: 0, error: null },
  scan(22, 4), scan(27, 4),
]

export const RECENT_RUNS_PREVIEWS: Record<string, RecentScanRun[]> = {
  runs: [
    scan(2, 5), scan(7, 5),
    { at: minutesAgo(12), kind: 'recent', trigger: 'interval', ok: false, checked: 0, actioned: 0, error: 'Mastodon API timed out after 20s: GET /api/v1/admin/accounts?local=true&order=new&limit=80' },
    { at: minutesAgo(13), kind: 'handles', trigger: 'webhook', ok: false, checked: 0, actioned: 0, error: 'Mastodon API timed out after 20s: GET /api/v1/admin/accounts/117793345951410701' },
    ...healthy.slice(3),
  ],
  'runs-ok': healthy,
  'runs-empty': [],
}
