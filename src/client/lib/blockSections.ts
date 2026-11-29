import { resolveSection } from './tabSections.ts'

export const BLOCK_SECTIONS = [
  { id: 'domains', label: 'Domains', icon: '🔗' },
  { id: 'email', label: 'Email domains', icon: '✉️' },
  { id: 'ip', label: 'IP addresses', icon: '🌐' },
] as const

export type BlockSection = typeof BLOCK_SECTIONS[number]['id']

export function blockSection(segment: string | undefined): BlockSection {
  return resolveSection(BLOCK_SECTIONS, segment)
}
