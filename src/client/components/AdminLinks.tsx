// OSS default: no operator admin links in the Admin flyout.
// A layer can override it through `saas_else_core/components/AdminLinks` to add links.
export interface AdminLinksProps { onClose: () => void }
export default function AdminLinks(_props: AdminLinksProps) { return null }
