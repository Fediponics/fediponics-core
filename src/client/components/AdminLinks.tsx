// OSS default: no operator admin links in the Admin flyout.
// The SaaS override (src/saas/client/components/AdminLinks.tsx) adds a Sentry link.
export interface AdminLinksProps { onClose: () => void }
export default function AdminLinks(_props: AdminLinksProps) { return null }
