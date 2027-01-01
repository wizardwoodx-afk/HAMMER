/**
 * Playbook step-graph analysis.
 *
 * A playbook's steps form an ordered chain (each step depends on the previous),
 * but authoring errors can break that: duplicate ids, a step that produces
 * nothing while declaring a dependency on nothing, an empty objective, a
 * verification list that checks nothing. This module is the static checker a
 * playbook author and the review surface share. Pure over `Playbook`.
 */

import type { Playbook, PlaybookStep } from '@co-think/contracts'

export interface StepGraph {
  readonly order: readonly PlaybookStep[]
  readonly ids: readonly string[]
  readonly byId: Readonly<Record<string, PlaybookStep>>
  readonly roots: readonly string[]
  readonly leaves: readonly string[]
  /** Longest dependency chain length (== step count for a linear chain). */
  readonly depth: number
}

export interface StepProblem {
  readonly stepId: string
  readonly problem: string
}

/**
 * Build the step graph for a playbook in declared order. The graph is a linear
 * chain by construction: step[i] depends on step[i-1], mirroring the compiler.
 */
export function buildStepGraph(playbook: Playbook): StepGraph {
  const order = playbook.steps
  const byId: Record<string, PlaybookStep> = {}
  for (const step of order) byId[step.id] = step
  return {
    order,
    ids: order.map((step) => step.id),
    byId,
    roots: order.length > 0 ? [order[0]!.id] : [],
    leaves: order.length > 0 ? [order[order.length - 1]!.id] : [],
    depth: order.length
  }
}

/** Structural problems in a playbook's steps (the compiler's stricter sibling). */
export function validateStepGraph(playbook: Playbook): readonly StepProblem[] {
  const problems: StepProblem[] = []
  const seen = new Set<string>()
  for (const step of playbook.steps) {
    if (!/^[a-z0-9][a-z0-9-]*$/u.test(step.id)) {
      problems.push({ stepId: step.id, problem: 'id must be lowercase kebab-case' })
    }
    if (seen.has(step.id)) {
      problems.push({ stepId: step.id, problem: 'duplicate id' })
    }
    seen.add(step.id)
    if (step.objective.trim().length === 0) {
      problems.push({ stepId: step.id, problem: 'objective is empty' })
    }
    if (step.verification.length === 0) {
      problems.push({ stepId: step.id, problem: 'no verification — the result cannot be checked' })
    }
    if (step.allowedTools.length === 0) {
      problems.push({ stepId: step.id, problem: 'no allowed tools' })
    }
  }
  return problems
}

/** Steps that write (reversible or worse) — the ones that change user state. */
export function writingSteps(playbook: Playbook): readonly PlaybookStep[] {
  return playbook.steps.filter(
    (step) => step.risk === 'reversible-write' || step.risk === 'external-write' || step.risk === 'destructive'
  )
}

/** Steps that are optional — skippable if the agent cannot complete them. */
export function optionalSteps(playbook: Playbook): readonly PlaybookStep[] {
  return playbook.steps.filter((step) => step.optional)
}

export interface RiskProfile {
  readonly counts: Readonly<Record<PlaybookStep['risk'], number>>
  /** The share of steps that write, 0..1 (null when there are no steps). */
  readonly writeShare: number | null
  readonly reads: number
  readonly writes: number
  /** Steps whose verification is empty (cannot be proven done). */
  readonly unverifiable: readonly string[]
}

/** A risk profile of a playbook's steps for the review surface. */
export function riskProfile(playbook: Playbook): RiskProfile {
  const counts: Record<PlaybookStep['risk'], number> = {
    read: 0,
    'reversible-write': 0,
    'external-write': 0,
    destructive: 0
  }
  let writes = 0
  const unverifiable: string[] = []
  for (const step of playbook.steps) {
    counts[step.risk] += 1
    if (step.risk !== 'read') writes += 1
    if (step.verification.length === 0) unverifiable.push(step.id)
  }
  const total = playbook.steps.length
  return {
    counts,
    writeShare: total === 0 ? null : writes / total,
    reads: counts.read,
    writes,
    unverifiable
  }
}

/** The steps between two ids (exclusive of the start), in declared order. */
export function stepsBetween(playbook: Playbook, fromId: string, toId: string): readonly PlaybookStep[] {
  const ids = playbook.steps.map((step) => step.id)
  const from = ids.indexOf(fromId)
  const to = ids.indexOf(toId)
  if (from === -1 || to === -1 || from >= to) return []
  return playbook.steps.slice(from + 1, to + 1)
}