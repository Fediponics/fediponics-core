import net from 'net'
import type { IftasSourceRow } from './db/iftas.js'

const LABEL_RE = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/

// A domain block also covers every subdomain, so a row like `com` or `*`
// would defederate a whole TLD from every instance auto-applying the list.
// Require a real hostname of at least two labels; IDNs are checked in their
// punycode form.
export function isBlockableDomain(domain: string): boolean {
  // URL parsing silently drops tabs and newlines, so refuse them up front.
  if (/[\p{Cc}\s]/u.test(domain)) return false
  let host: string
  try {
    host = new URL(`https://${domain}`).hostname
  } catch {
    return false
  }
  // An ASCII entry must parse back to itself, so paths, ports and escapes are out.
  if (/^[ -~]*$/.test(domain) && host !== domain) return false
  if (host.length > 253 || net.isIP(host.replace(/^\[|\]$/g, ''))) return false
  const labels = host.split('.')
  return labels.length >= 2 && labels.every((l) => LABEL_RE.test(l))
}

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
    if (!isBlockableDomain(domain)) {
      console.warn(`[iftas] skipping row with an unblockable domain: ${JSON.stringify(domain.slice(0, 100))}`)
      continue
    }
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
