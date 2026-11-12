// Placeholders a warning preset can use. They're filled in when the preset is
// picked, so the moderator sees and can edit the final text before sending.
export interface WarningContext {
  // "alice" or "alice@remote.example", with or without a leading @.
  acct: string
  displayName?: string | null
  instance?: string | null
  // Rule texts from the report; absent outside reports.
  rules?: string[] | null
  reportCategory?: string | null
}

export const WARNING_VARIABLES: { name: string; description: string }[] = [
  { name: 'username', description: "The account's handle, like @alice" },
  { name: 'display_name', description: 'Their display name, or the handle if they have none' },
  { name: 'instance', description: 'Your server, like mastodon.example' },
  { name: 'rules', description: 'The rules the report says were broken, one per line (reports only)' },
  { name: 'report_category', description: 'Why it was reported: spam, illegal content, … (reports only)' },
]

const CATEGORY_TEXT = new Map([
  ['spam', 'spam'],
  ['legal', 'illegal content'],
  ['violation', 'breaking the server rules'],
  ['other', 'other concerns'],
])

// Maps, so names like {constructor} don't resolve to Object.prototype members.
function values(ctx: WarningContext): Map<string, string | null> {
  const handle = ctx.acct.startsWith('@') ? ctx.acct : `@${ctx.acct}`
  const category = ctx.reportCategory
  return new Map<string, string | null>([
    ['username', handle],
    ['display_name', ctx.displayName?.trim() || handle],
    ['instance', ctx.instance || null],
    ['rules', ctx.rules?.length ? ctx.rules.map(r => `- ${r}`).join('\n') : null],
    ['report_category', category ? CATEGORY_TEXT.get(category) ?? category : null],
  ])
}

const PATTERN = /\{(\w+)\}/g

// Unknown or unavailable variables stay as written, so they're easy to spot.
export function fillWarningVariables(text: string, ctx: WarningContext): string {
  const v = values(ctx)
  return text.replace(PATTERN, (match, name: string) => v.get(name) ?? match)
}

// Known variables still in the text, e.g. {rules} outside a report.
export function unfilledVariables(text: string): string[] {
  const known = new Set(WARNING_VARIABLES.map(v => v.name))
  return [...new Set([...text.matchAll(PATTERN)].map(m => m[1]).filter(n => known.has(n)))]
}
