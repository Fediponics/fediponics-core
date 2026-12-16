import { validateRegexGroup, MAX_REGEX_LINES } from '../../../shared/scanner-regex.ts'
import type { ScannerForm } from './scannerForm.ts'

type SaveCheckedFields = Pick<ScannerForm,
  'silenceEnabled' | 'silenceThreshold' | 'freezeEnabled' | 'freezeThreshold' |
  'suspendEnabled' | 'suspendThreshold' | 'customKeywordGroups'>

// The reason the scanner settings can't be saved yet, or null if they can.
export function scannerSaveBlocker(form: SaveCheckedFields): string | null {
  const enabledThresholds = [
    form.silenceEnabled && form.silenceThreshold,
    form.freezeEnabled && form.freezeThreshold,
    form.suspendEnabled && form.suspendThreshold,
  ].filter((v): v is number => v !== false)
  for (let i = 1; i < enabledThresholds.length; i++) {
    if (enabledThresholds[i] <= enabledThresholds[i - 1]) {
      return 'Enabled thresholds must be in ascending order: silence < freeze < suspend'
    }
  }
  for (const group of form.customKeywordGroups) {
    if (!group.useRegex) continue
    const v = validateRegexGroup(group.words)
    if (v.tooManyLines) {
      return `"${group.label}" has ${group.words.length} regex patterns, over the limit of ${MAX_REGEX_LINES}. Remove some before saving.`
    }
    if (v.lineIssues.length > 0) {
      return `"${group.label}" has an invalid regex pattern (line ${v.lineIssues[0].line + 1}: ${v.lineIssues[0].message}). Fix it before saving.`
    }
    if (v.programTooLarge) {
      return `"${group.label}"'s combined regex pattern is too complex. Simplify or remove some patterns before saving.`
    }
  }
  return null
}
