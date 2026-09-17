// The 6 IFTAS-maintained federation denylists (see
// https://about.iftas.org/library/denylist-resources/). Third-party lists
// (Garden Fence, The Bad Space, FediSeer) are out of scope: they publish no
// stable, machine-readable format.
//
// Each CSV export is in Mastodon's own admin-import shape:
//   #domain,#severity,#reject_media,#reject_reports,#public_comment,#obfuscate
// (verified 2026-09-06 by fetching each URL directly). There's no separate
// category column: IFTAS embeds tags like "iftas:hate-speech;spam" inside
// public_comment.
export interface IftasCatalogList {
  id: string
  name: string
  description: string
  csvUrl: string
  docsUrl: string
}

// IFTAS's own page describing what's on the list and why, so an admin can
// review what they're about to subscribe to before it starts suggesting (or,
// with auto-apply, applying) blocks. The three CARIAD severity tiers share
// one page — IFTAS doesn't document them separately. Omnibus has no page of
// its own; the general denylist-resources page (which covers all the lists
// it aggregates) is the closest equivalent.
const DNI_DOCS_URL = 'https://about.iftas.org/library/iftas-dni-list/'
const AUD_DOCS_URL = 'https://about.iftas.org/library/iftas-abandoned-and-unmanaged-domain-list/'
const CARIAD_DOCS_URL = 'https://about.iftas.org/library/iftas-cariad-denylist/'
const GENERAL_DOCS_URL = 'https://about.iftas.org/library/denylist-resources/'

// Set only in the e2e test environment (see playwright.config.ts) to point
// every list's csvUrl at the mock server's own /mock-iftas/<listId> instead
// of the real Google Sheets export, so tests can seed exact CSV content
// without hitting the real internet. Unset (and thus a no-op) everywhere else.
const CSV_BASE_OVERRIDE = process.env.IFTAS_CSV_BASE_URL
function csvUrlFor(id: string, prodUrl: string): string {
  return CSV_BASE_OVERRIDE ? `${CSV_BASE_OVERRIDE}/${id}` : prodUrl
}

export const IFTAS_CATALOG: IftasCatalogList[] = [
  {
    id: 'dni',
    name: 'DNI (Do Not Interact)',
    description: 'Domains flagged for harmful behavior, reviewed and labeled by IFTAS.',
    csvUrl: csvUrlFor('dni', 'https://docs.google.com/spreadsheets/d/1ZdYPSmQH0rO4K9Pp1AmbRu9G1kFnmjuj0X-4bZ4x3hI/export?format=csv&gid=0'),
    docsUrl: DNI_DOCS_URL,
  },
  {
    id: 'aud',
    name: 'AUD (Abandoned & Unmanaged Domains)',
    description: 'Known spammers and abandoned servers, reviewed and labeled by IFTAS.',
    csvUrl: csvUrlFor('aud', 'https://docs.google.com/spreadsheets/d/1GncL-pWPqadit7MvWqm4mxpX-hZ77HrLpAU2K63F29c/export?format=csv&gid=0'),
    docsUrl: AUD_DOCS_URL,
  },
  {
    id: 'cariad_51',
    name: 'CARIAD 51%',
    description: 'Domain Observatory: servers blocked by 51%+ of monitored Mastodon instances.',
    csvUrl: csvUrlFor('cariad_51', 'https://docs.google.com/spreadsheets/d/1qSY6DMDDRSozdeSnqm1vhOEwHRhNL5WPr8V1UcpAuI4/export?format=csv&gid=0'),
    docsUrl: CARIAD_DOCS_URL,
  },
  {
    id: 'cariad_66',
    name: 'CARIAD 66%',
    description: 'Domain Observatory: servers blocked by 66%+ of monitored Mastodon instances.',
    csvUrl: csvUrlFor('cariad_66', 'https://docs.google.com/spreadsheets/d/1gcSZUJ76p3gpiKpfNsBerfybmnlHtPVJr6s3GMtcfKk/export?format=csv&gid=0'),
    docsUrl: CARIAD_DOCS_URL,
  },
  {
    id: 'cariad_80',
    name: 'CARIAD 80%',
    description: 'Domain Observatory: servers blocked by 80%+ of monitored Mastodon instances.',
    csvUrl: csvUrlFor('cariad_80', 'https://docs.google.com/spreadsheets/d/1ZekgVnMQNrwgGKumnifZiUZ3vPIgeveQcQshfx4kSRw/export?format=csv&gid=0'),
    docsUrl: CARIAD_DOCS_URL,
  },
  {
    id: 'omnibus',
    name: 'Omnibus',
    description: 'Aggregates DNI, AUD, and the CARIAD 51% list into one file.',
    csvUrl: csvUrlFor('omnibus', 'https://docs.google.com/spreadsheets/d/1ESDs26loBwamLL1HFbR6e_bUa8qEZNLckupu89t33M8/export?format=csv&gid=0'),
    docsUrl: GENERAL_DOCS_URL,
  },
]

export function getIftasCatalogList(listId: string): IftasCatalogList | null {
  return IFTAS_CATALOG.find((l) => l.id === listId) ?? null
}
