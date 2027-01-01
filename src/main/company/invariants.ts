/**
 * Cross-record invariants for a persisted company document.
 *
 * The zod schemas prove each record is well formed. These checks prove the
 * records agree with each other: one tenant per file, unique ids, a valid
 * reporting tree, resolvable references, one budget per scope, and a spend
 * tally that matches every budget's counter. They run before a write and
 * after a load, so a file that is hand-edited or copied between profiles is
 * refused instead of served.
 */
import type { CompanyState, Goal } from './schemas'
import { reportingTreeProblems } from './tree'

export interface StateProblem {
  code: string
  message: string
}

function duplicates(kind: string, ids: readonly string[]): StateProblem[] {
  const seen = new Set<string>()
  const repeated = new Set<string>()
  for (const id of ids) {
    if (seen.has(id)) repeated.add(id)
    seen.add(id)
  }
  return [...repeated].sort().map((id) => ({
    code: 'state/duplicate-id',
    message: `${kind} id "${id}" appears more than once.`
  }))
}

function goalCycleIds(goals: readonly Goal[]): string[] {
  const byId = new Map(goals.map((goal) => [goal.id, goal]))
  const inCycle = new Set<string>()
  for (const goal of goals) {
    const order: string[] = []
    let current: string | null = goal.id
    while (current !== null && !order.includes(current)) {
      order.push(current)
      current = byId.get(current)?.parentId ?? null
    }
    if (current !== null) {
      for (const id of order.slice(order.indexOf(current))) inCycle.add(id)
    }
  }
  return [...inCycle].sort()
}

export function companyStateProblems(state: CompanyState): StateProblem[] {
  const problems: StateProblem[] = []
  const organizationId = state.organization.id

  const tenant = (kind: string, id: string, recordOrganizationId: string): void => {
    if (recordOrganizationId !== organizationId) {
      problems.push({
        code: 'tenant/mismatch',
        message: `${kind} "${id}" belongs to organization "${recordOrganizationId}", not "${organizationId}".`
      })
    }
  }

  for (const agent of state.agents) tenant('Agent', agent.id, agent.organizationId)
  for (const goal of state.goals) tenant('Goal', goal.id, goal.organizationId)
  for (const budget of state.budgets) tenant('Budget', budget.id, budget.organizationId)
  for (const heartbeat of state.heartbeats) tenant('Heartbeat', heartbeat.id, heartbeat.organizationId)
  for (const spend of state.spends) tenant('Spend', spend.id, spend.organizationId)
  for (const entry of state.activity) tenant('Activity', entry.id, entry.organizationId)

  problems.push(
    ...duplicates('Agent', state.agents.map((agent) => agent.id)),
    ...duplicates('Goal', state.goals.map((goal) => goal.id)),
    ...duplicates('Budget', state.budgets.map((budget) => budget.id)),
    ...duplicates('Heartbeat', state.heartbeats.map((heartbeat) => heartbeat.id)),
    ...duplicates('Spend', state.spends.map((spend) => spend.id)),
    ...duplicates('Activity', state.activity.map((entry) => entry.id))
  )

  for (const problem of reportingTreeProblems(state.agents)) {
    problems.push({ code: problem.code, message: problem.message })
  }

  const agentIds = new Set(state.agents.map((agent) => agent.id))
  const goalIds = new Set(state.goals.map((goal) => goal.id))
  for (const goal of state.goals) {
    if (goal.parentId !== null && !goalIds.has(goal.parentId)) {
      problems.push({
        code: 'goal/parent-not-found',
        message: `Goal "${goal.id}" names parent "${goal.parentId}", which does not exist.`
      })
    }
    if (goal.ownerAgentId !== null && !agentIds.has(goal.ownerAgentId)) {
      problems.push({
        code: 'goal/owner-not-found',
        message: `Goal "${goal.id}" names owner "${goal.ownerAgentId}", who does not exist.`
      })
    }
  }
  const goalCycles = goalCycleIds(state.goals)
  if (goalCycles.length > 0) {
    problems.push({ code: 'goal/cycle', message: `The goal tree loops through ${goalCycles.join(' -> ')}.` })
  }

  const budgetKeys = new Set<string>()
  for (const budget of state.budgets) {
    const key = `${budget.scope}:${budget.scopeId}`
    if (budgetKeys.has(key)) {
      problems.push({ code: 'budget/duplicate-scope', message: `More than one budget for ${key}.` })
    }
    budgetKeys.add(key)
    if (budget.scope === 'company' && budget.scopeId !== organizationId) {
      problems.push({
        code: 'budget/invalid-scope',
        message: `Company budget "${budget.id}" is scoped to "${budget.scopeId}", not "${organizationId}".`
      })
    }
    if (budget.scope === 'agent' && !agentIds.has(budget.scopeId)) {
      problems.push({
        code: 'budget/invalid-scope',
        message: `Agent budget "${budget.id}" is scoped to "${budget.scopeId}", who does not exist.`
      })
    }
    if (budget.spentCents > budget.limitCents) {
      problems.push({
        code: 'budget/over-limit',
        message: `Budget "${budget.id}" has spent ${budget.spentCents} of a ${budget.limitCents} cent limit.`
      })
    }
  }

  for (const heartbeat of state.heartbeats) {
    if (!agentIds.has(heartbeat.agentId)) {
      problems.push({
        code: 'heartbeat/agent-not-found',
        message: `Heartbeat "${heartbeat.id}" is assigned to "${heartbeat.agentId}", who does not exist.`
      })
    }
  }

  const budgetIds = new Set(state.budgets.map((budget) => budget.id))
  const tally = new Map<string, number>()
  const idempotencyKeys = new Set<string>()
  for (const spend of state.spends) {
    for (const budgetId of spend.budgetIds) {
      if (!budgetIds.has(budgetId)) {
        problems.push({
          code: 'spend/budget-not-found',
          message: `Spend "${spend.id}" references budget "${budgetId}", which does not exist.`
        })
        continue
      }
      tally.set(budgetId, (tally.get(budgetId) ?? 0) + spend.amountCents)
    }
    if (spend.agentId !== null && !agentIds.has(spend.agentId)) {
      problems.push({
        code: 'spend/agent-not-found',
        message: `Spend "${spend.id}" names agent "${spend.agentId}", who does not exist.`
      })
    }
    if (spend.idempotencyKey !== null) {
      if (idempotencyKeys.has(spend.idempotencyKey)) {
        problems.push({
          code: 'spend/duplicate-idempotency-key',
          message: `Spend idempotency key "${spend.idempotencyKey}" appears more than once.`
        })
      }
      idempotencyKeys.add(spend.idempotencyKey)
    }
  }
  for (const budget of state.budgets) {
    const recorded = tally.get(budget.id) ?? 0
    if (recorded !== budget.spentCents) {
      problems.push({
        code: 'budget/tally-mismatch',
        message: `Budget "${budget.id}" says it spent ${budget.spentCents}, but its spend records total ${recorded}.`
      })
    }
  }

  return problems
}
