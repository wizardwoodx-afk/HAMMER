/**
 * Progressive disclosure for behavioural principles.
 *
 * The full registry never enters a prompt. Only approved principles that match
 * the current mode and capability family are selected, strongest first, and the
 * rendered hint is capped in items and characters.
 */
import type { EvidenceStrength, Mode, PrincipleRecord } from './types'

const STRENGTH_RANK: Record<EvidenceStrength, number> = {
  strong: 4,
  moderate: 3,
  weak: 2,
  conflicting: 1,
  insufficient: 0,
}

export interface PrincipleSelection {
  mode: Mode
  capabilityFamily?: string
  maxItems?: number
}

export function selectPrinciples(principles: PrincipleRecord[], selection: PrincipleSelection): PrincipleRecord[] {
  const maxItems = selection.maxItems ?? 3
  return principles
    .filter((principle) => principle.reviewStatus === 'approved')
    .filter((principle) => principle.contexts.modes.length === 0 || principle.contexts.modes.includes(selection.mode))
    .filter(
      (principle) =>
        !selection.capabilityFamily ||
        principle.contexts.capabilityFamilies.length === 0 ||
        principle.contexts.capabilityFamilies.includes(selection.capabilityFamily),
    )
    .sort((a, b) => STRENGTH_RANK[b.strength] - STRENGTH_RANK[a.strength] || a.id.localeCompare(b.id))
    .slice(0, Math.max(0, maxItems))
}

/** Render the selected principles as at most `maxChars` characters, keeping whole lines only. */
export function renderPrincipleContext(principles: PrincipleRecord[], maxChars = 600): string {
  const lines: string[] = []
  let used = 0
  for (const principle of principles) {
    const line = `- [${principle.id}] ${principle.statement} (${principle.strength})`
    if (used + line.length + 1 > maxChars) break
    lines.push(line)
    used += line.length + 1
  }
  return lines.join('\n')
}
