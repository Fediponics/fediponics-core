// Rendered in place of a gated tab's real content (see DashboardContent.tsx).
// A real marketing pitch, not a bare lock icon — a Basic customer who's
// never seen this feature should understand what they'd be unlocking.
const FEATURE_COPY = {
  onboarding: {
    title: 'Guided Onboarding',
    description: 'Automatically reach out to new members with a friendly, customizable welcome flow the moment they join.',
    bullets: ['Trigger on new signups via webhook', 'Editable message templates', 'Track sends and engagement'],
  },
  reports: {
    title: 'Moderation Reports Inbox',
    description: 'Review and resolve member-submitted reports directly from your dashboard, without switching to Mastodon’s admin UI.',
    bullets: ['See report details and history', 'Resolve or reopen in one click', 'Stay in one unified admin surface'],
  },
  scanner_stats: {
    title: 'Scanner Stats',
    description: 'See how the bot scanner is performing over time: daily and monthly trends, and a breakdown of which signals are actually catching spam.',
    bullets: ['Daily and monthly action charts', 'Signal-by-signal breakdown', 'Spot trends before they become a problem'],
  },
} as const

export type UpsellFeature = keyof typeof FEATURE_COPY

export default function FeatureUpsell({ feature }: { feature: UpsellFeature }) {
  const copy = FEATURE_COPY[feature]
  return (
    <div className="max-w-xl mx-auto py-16 text-center">
      <p className="text-4xl mb-4">✨</p>
      <h2 className="text-xl font-semibold text-gray-900 mb-2">{copy.title}</h2>
      <p className="text-gray-600 mb-4">{copy.description}</p>
      <ul className="text-sm text-gray-500 mb-6 space-y-1">
        {copy.bullets.map(b => <li key={b}>{b}</li>)}
      </ul>
      <p className="text-sm font-medium text-gray-700">Upgrade your plan to unlock this feature.</p>
    </div>
  )
}
