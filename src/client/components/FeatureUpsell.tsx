// Rendered in place of a gated tab's real content (see DashboardContent.tsx).
// Core has no plan/entitlement concept — auth.entitlements is always
// undefined here, so `locked` is never true and this never actually renders.
// A generic fallback (not per-feature marketing copy, which is SaaS-only) is
// what ships here so it stays harmless if that ever changes. The SaaS layer
// overrides this via saas_else_core/components/FeatureUpsell with the real,
// feature-specific pitch.
export type UpsellFeature = 'onboarding' | 'reports' | 'scanner_stats' | 'notifications' | 'timeline_scan'

export default function FeatureUpsell({ feature: _feature }: { feature: UpsellFeature }) {
  return (
    <div className="max-w-xl mx-auto py-16 text-center">
      <p className="text-4xl mb-4">🔒</p>
      <p className="text-sm font-medium text-gray-700">This feature requires a plan upgrade.</p>
    </div>
  )
}
