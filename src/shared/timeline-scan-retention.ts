// Timeline scan keeps a matched post's text, and a match that didn't file a
// report, this long. A match that filed a report stays, without the text, as
// the record of the report, as long as the SaaS action log (183 days).
export const TIMELINE_SCAN_MATCH_RETENTION_DAYS = 7
export const TIMELINE_SCAN_REPORTED_MATCH_RETENTION_DAYS = 183
// At most this many matches that didn't file a report per instance; the oldest go first.
export const TIMELINE_SCAN_MAX_MATCHES_PER_INSTANCE = 5000
