// Core no-op. The SaaS layer overrides this via saas_else_core/components/BillingBanner.
// activeTab lets an override stay out of the way on the page it would point at.
export default function BillingBanner(_props: { activeTab: string }) {
  return null
}
