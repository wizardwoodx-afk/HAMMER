/**
 * The reporting tree, as a pure check.
 *
 * The organization has exactly one root. Every other member names exactly one
 * manager inside the same organization, and following `reportsTo` from any
 * member always terminates at that root. These rules are checked on every
 * mutation and again when a file is loaded, so a hand-edited file cannot
 * introduce a second root or a detached loop.
 */
import type { AgentMember } from './schemas'

export type TreeProblemCode =
  | 'agent/duplicate-id'
  | 'agent/unknown-manager'
  | 'agent/self-manager'
  | 'agent/cycle'
  | 'agent/multiple-roots'
  | 'agent/root-required'

export interface TreeProblem {
  code: TreeProblemCode
  message: string
}

type TreeNode = Pick<AgentMember, 'id' | 'reportsTo'>

export function reportingTreeProblems(members: readonly TreeNode[]): TreeProblem[] {
  const problems: TreeProblem[] = []
  if (members.length === 0) return problems

  const byId = new Map<string, TreeNode>()
  for (const member of members) {
    if (byId.has(member.id)) {
      problems.push({ code: 'agent/duplicate-id', message: `Agent id "${member.id}" appears more than once.` })
      continue
    }
    byId.set(member.id, member)
  }

  for (const member of byId.values()) {
    if (member.reportsTo === null) continue
    if (member.reportsTo === member.id) {
      problems.push({ code: 'agent/self-manager', message: `Agent "${member.id}" cannot report to itself.` })
      continue
    }
    if (!byId.has(member.reportsTo)) {
      problems.push({
        code: 'agent/unknown-manager',
        message: `Agent "${member.id}" reports to "${member.reportsTo}", who is not in this organization.`
      })
    }
  }

  const roots = [...byId.values()].filter((member) => member.reportsTo === null)

  const inCycle = new Set<string>()
  for (const start of byId.keys()) {
    const order: string[] = []
    let current: string | null = start
    while (current !== null && !order.includes(current)) {
      order.push(current)
      current = byId.get(current)?.reportsTo ?? null
    }
    if (current !== null) {
      for (const id of order.slice(order.indexOf(current))) inCycle.add(id)
    }
  }
  if (inCycle.size > 0) {
    problems.push({
      code: 'agent/cycle',
      message: `The reporting tree loops through ${[...inCycle].sort().join(' -> ')}.`
    })
  }

  /* Reported after a cycle: a loop that leaves no root is a cycle first, and
     saying "no root" would hide the actual defect. */
  if (roots.length === 0) {
    problems.push({ code: 'agent/root-required', message: 'The organization needs exactly one root agent.' })
  } else if (roots.length > 1) {
    problems.push({
      code: 'agent/multiple-roots',
      message: `The organization has ${roots.length} roots (${roots.map((root) => root.id).sort().join(', ')}); it needs exactly one.`
    })
  }

  return problems
}

export function reportingTreeIsValid(members: readonly TreeNode[]): boolean {
  return reportingTreeProblems(members).length === 0
}
