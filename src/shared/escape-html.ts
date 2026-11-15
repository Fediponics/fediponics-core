// For text and double-quoted attributes in HTML and XML. No imports, so
// scripts/build-rss.mjs can load it directly.
export function escapeHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}
