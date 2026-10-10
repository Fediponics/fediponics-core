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
  // Current "Filter checks" query, so the section can expand and highlight
  // its matches like the core sections do.
  filterText?: string
}

// What the "Filter checks" box can find in a section. `signalKey` ties a
// row to its scored-signal key so stats links can land on it.
export interface ScannerExtraSectionSearch {
  title: string
  signals: { label: string; desc: string; signalKey?: string }[]
}

export type ScannerExtraSection = (props: ScannerExtraSectionProps) => ReactNode

const sections: ScannerExtraSection[] = []
const searches = new Map<ScannerExtraSection, ScannerExtraSectionSearch>()

export function registerScannerExtraSection(section: ScannerExtraSection, search?: ScannerExtraSectionSearch): void {
  // Idempotent: re-imports (e.g. HMR) must not register the same section twice.
  if (!sections.includes(section)) sections.push(section)
  if (search) searches.set(section, search)
}

export function getScannerExtraSearch(): ScannerExtraSectionSearch[] {
  return [...searches.values()]
}

// True for a scored-signal key owned by a registered extra section, so
// stats views can set those signals apart without core naming them.
export function isScannerExtraSignal(key: string): boolean {
  return getScannerExtraSearch().some((s) => s.signals.some((sig) => sig.signalKey === key))
}

export function getScannerExtraSections(): ScannerExtraSection[] {
  return sections
}

// Shown under the scanner's enable switch, for anything a deployment needs
// an admin to know before turning the scanner on.
export interface ScannerEnableNoticeProps {
  scannerEnabled: boolean
  // Runs the "Filter checks" search, which opens the matching section.
  showChecks: (query: string) => void
}

export type ScannerEnableNotice = (props: ScannerEnableNoticeProps) => ReactNode

const enableNotices: ScannerEnableNotice[] = []

export function registerScannerEnableNotice(notice: ScannerEnableNotice): void {
  if (!enableNotices.includes(notice)) enableNotices.push(notice)
}

export function getScannerEnableNotices(): ScannerEnableNotice[] {
  return enableNotices
}
