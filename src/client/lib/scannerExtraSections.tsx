import type { ReactNode } from 'react'

// Client-side extension seam for the scanner settings UI, mirroring the
// server's scanner-hooks. BotScannerTab renders any registered section
// after scoring. OSS registers nothing; SaaS registers cross-instance
// signals at boot. Sections manage their own state/persistence,
// independent of the core config form.

// Imperative handle a section publishes so "Save settings" can include
// it: report unsaved edits, persist on save. save() resolves true on
// success or when there was nothing to save.
export interface ScannerExtraSectionHandle {
  isDirty: boolean
  save: () => Promise<boolean>
}

export interface ScannerExtraSectionProps {
  instanceUrl: string
  appRole: 'owner' | 'admin' | 'user'
  // Sections call this (e.g. from an effect) whenever their dirty state changes,
  // registering the current handle — or null on unmount — so the parent can wire
  // them into the shared Save button. The parent passes a stable callback.
  register: (handle: ScannerExtraSectionHandle | null) => void
}

export type ScannerExtraSection = (props: ScannerExtraSectionProps) => ReactNode

const sections: ScannerExtraSection[] = []

export function registerScannerExtraSection(section: ScannerExtraSection): void {
  // Idempotent: re-imports (e.g. HMR) must not register the same section twice.
  if (!sections.includes(section)) sections.push(section)
}

export function getScannerExtraSections(): ScannerExtraSection[] {
  return sections
}
