/**
 * Playbook catalog: a deterministic summary, search, and tool-coverage view
 * over a set of playbooks.
 *
 * Pure over `Playbook` records - no DB, no clock. This is what a library or
 * "browse playbooks" surface renders, and it is the same for every reader of
 * the same set.
 */

import type { Playbook, PlaybookStep } from '@co-think/contracts'

export type PlaybookCategory = Playbook['category']

export const PLAYBOOK_CATEGORIES: readonly PlaybookCategory[] = [
  'research',
  'writing',
  'operations',
  'review',
  'personal',
  'custom'
]

export interface CatalogEntry {
  readonly playbook: Playbook
  readonly stepCount: number
  readonly requiredInputs: number
  readonly tools: readonly string[]
  readonly highestRisk: PlaybookStep['risk']
}

export interface CatalogSummary {
  readonly total: number
  readonly byCategory: Readonly<Record<PlaybookCategory, number>>
  readonly builtIn: number
  readonly custom: number
  readonly withInputs: number
  /** Every distinct tool used across the catalog, sorted. */
  readonly tools: readonly string[]
}

const RISK_ORDER: Readonly<Record<PlaybookStep['risk'], number>> = {
  read: 0,
  'reversible-write': 1,
  'external-write': 2,
  destructive: 3
}

/** The highest-risk step in a playbook (what the reviewer must weigh). */
export function highestRisk(steps: readonly PlaybookStep[]): PlaybookStep['risk'] {
  let worst: PlaybookStep['risk'] = 'read'
  for (const step of steps) {
    if (RISK_ORDER[step.risk] > RISK_ORDER[worst]) {
      worst = step.risk
    }
  }
  return worst
}

/** Build one catalog entry (steps, inputs, tools, risk) for a playbook. */
export function catalogEntry(playbook: Playbook): CatalogEntry {
  const tools = new Set<string>()
  for (const step of playbook.steps) {
    for (const tool of step.allowedTools) tools.add(tool)
  }
  return {
    playbook,
    stepCount: playbook.steps.length,
    requiredInputs: playbook.inputs.filter((input) => input.required).length,
    tools: [...tools].sort(),
    highestRisk: highestRisk(playbook.steps)
  }
}

/** Summarize a catalog: counts by category, built-in vs custom, tool coverage. */
export function catalogSummary(playbooks: readonly Playbook[]): CatalogSummary {
  const byCategory = new Map<PlaybookCategory, number>(PLAYBOOK_CATEGORIES.map((c) => [c, 0]))
  const tools = new Set<string>()
  let builtIn = 0
  let custom = 0
  let withInputs = 0
  for (const playbook of playbooks) {
    byCategory.set(playbook.category, (byCategory.get(playbook.category) ?? 0) + 1)
    if (playbook.builtIn) builtIn += 1
    else custom += 1
    if (playbook.inputs.length > 0) withInputs += 1
    for (const step of playbook.steps) {
      for (const tool of step.allowedTools) tools.add(tool)
    }
  }
  return {
    total: playbooks.length,
    byCategory: {
      research: byCategory.get('research') ?? 0,
      writing: byCategory.get('writing') ?? 0,
      operations: byCategory.get('operations') ?? 0,
      review: byCategory.get('review') ?? 0,
      personal: byCategory.get('personal') ?? 0,
      custom: byCategory.get('custom') ?? 0
    },
    builtIn,
    custom,
    withInputs,
    tools: [...tools].sort()
  }
}

/** Case-insensitive search over name, description, category, and tool names. */
export function searchPlaybooks(playbooks: readonly Playbook[], query: string): readonly Playbook[] {
  const needle = query.trim().toLowerCase()
  if (needle.length === 0) return playbooks
  return playbooks.filter((playbook) => {
    const haystack = [playbook.name, playbook.description, playbook.category, ...catalogEntry(playbook).tools]
      .join('\n')
      .toLowerCase()
    return haystack.includes(needle)
  })
}

/** Group playbooks by category, each group sorted by name. Categories keep a fixed order. */
export function groupByCategory(
  playbooks: readonly Playbook[]
): Readonly<Record<PlaybookCategory, readonly Playbook[]>> {
  const groups = new Map<PlaybookCategory, Playbook[]>(PLAYBOOK_CATEGORIES.map((c) => [c, []]))
  for (const playbook of playbooks) {
    groups.get(playbook.category)?.push(playbook)
  }
  const sorted = (list: Playbook[]): readonly Playbook[] =>
    [...list].sort((a, b) => a.name.localeCompare(b.name))
  return {
    research: sorted(groups.get('research') ?? []),
    writing: sorted(groups.get('writing') ?? []),
    operations: sorted(groups.get('operations') ?? []),
    review: sorted(groups.get('review') ?? []),
    personal: sorted(groups.get('personal') ?? []),
    custom: sorted(groups.get('custom') ?? [])
  }
}

/** How many playbooks can run with zero inputs (no user data required). */
export function zeroInputCount(playbooks: readonly Playbook[]): number {
  return playbooks.filter((playbook) => playbook.inputs.length === 0).length
}

/** Distinct tools across the catalog that touch the network or are destructive. */
export function sensitiveTools(playbooks: readonly Playbook[]): readonly string[] {
  const found = new Set<string>()
  for (const playbook of playbooks) {
    for (const step of playbook.steps) {
      if (step.risk === 'external-write' || step.risk === 'destructive') {
        for (const tool of step.allowedTools) found.add(tool)
      }
    }
  }
  return [...found].sort()
}