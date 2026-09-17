import type { IftasSourceRow } from './db/iftas.js'

// Minimal RFC4180 line splitter: the live IFTAS exports never quote a field
// (verified against all 6 lists), but a public_comment containing a comma
// would need quoting to stay valid CSV, so this tolerates it rather than
// silently misaligning columns if IFTAS ever adds one.
function parseCsvLine(line: string): string[] {
  const fields: string[] = []
  let field = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { field += '"'; i++ } else { inQuotes = false }
      } else {
        field += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      fields.push(field)
      field = ''
    } else {
      field += ch
    }
  }
  fields.push(field)
  return fields
}

const TRUTHY = new Set(['true', '1', 'yes'])

// Expected columns (Mastodon's own admin-import shape, which is exactly
// what IFTAS publishes): #domain,#severity,#reject_media,#reject_reports,#public_comment,#obfuscate
export function parseIftasCsv(csvText: string): IftasSourceRow[] {
  const lines = csvText.split(/\r?\n/).filter((l) => l.trim().length > 0)
  const rows: IftasSourceRow[] = []
  for (const line of lines) {
    const cols = parseCsvLine(line)
    const domain = (cols[0] ?? '').trim().toLowerCase()
    if (!domain || domain.startsWith('#')) continue // header row
    rows.push({
      domain,
      // A blank severity defaults to the least severe option (silence) rather
      // than the most severe (suspend): per IFTAS's own recommendation, an
      // ambiguous/incomplete row should fail toward less impact, not more.
      severity: (cols[1] ?? '').trim().toLowerCase() || 'silence',
      reject_media: TRUTHY.has((cols[2] ?? '').trim().toLowerCase()),
      reject_reports: TRUTHY.has((cols[3] ?? '').trim().toLowerCase()),
      public_comment: (cols[4] ?? '').trim() || null,
      obfuscate: TRUTHY.has((cols[5] ?? '').trim().toLowerCase()),
    })
  }
  return rows
}
