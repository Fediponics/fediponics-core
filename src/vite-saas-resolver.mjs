import fs from 'node:fs'
import path from 'node:path'

// GitLab-style `ee_else_ce` resolver.
//
// Imports prefixed with `saas_else_core/` resolve to the FIRST configured layer
// that actually contains the file. In this private repo the SaaS layer is listed
// first and wins; in the public OSS mirror (which has no src/saas — see
// scripts/sync-public.sh) the only layer is core, so the same import transparently
// falls back to the core default. This lets a file in src/core/ reference an
// extension point by a stable specifier without ever importing SaaS code by path.
//
// The public repo owns its own vite.config and passes its own `layers` (just its
// synced core dir), so this helper is layout-agnostic: paths are resolved against
// `root` (defaults to the Vite project cwd), never relative to this file.
export function saasElseCorePlugin({
  prefix = 'saas_else_core/',
  layers = ['src/core/client'],
  root = process.cwd(),
  extensions = ['.tsx', '.ts', '.jsx', '.js'],
} = {}) {
  const resolveInLayer = (base) => {
    if (fs.existsSync(base) && fs.statSync(base).isFile()) return base
    for (const ext of extensions) {
      if (fs.existsSync(base + ext)) return base + ext
    }
    for (const ext of extensions) {
      const indexFile = path.join(base, `index${ext}`)
      if (fs.existsSync(indexFile)) return indexFile
    }
    return null
  }

  return {
    name: 'saas-else-core',
    enforce: 'pre',
    resolveId(source) {
      if (!source.startsWith(prefix)) return null
      const sub = source.slice(prefix.length)
      for (const layer of layers) {
        const hit = resolveInLayer(path.resolve(root, layer, sub))
        if (hit) return hit
      }
      // Fall through to Vite's default resolution so the failure is a normal,
      // legible "module not found" pointing at the original specifier.
      return null
    },
  }
}
