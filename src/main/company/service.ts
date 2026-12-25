/**
 * The company service: the control-plane operations over one organization.
 *
 * Every public method takes the organization id first and only ever reads or
 * writes that tenant's document. Mutations return a typed `CompanyResult`
 * instead of throwing: a refusal (a reporting cycle, an over-budget spend) is
 * an answer the caller branches on by `code`, not an exception.
 *
 * This service does not run agents. Heartbeats leave through
 * `CompanyRuntimePort`, where the runtime still answers to Nomos and the
 * approval broker.
 */
import { z } from 'zod'
import {
  AddAgentInputSchema,
  CreateOrganizationInputSchema,
  RecordSpendInputSchema,
  RequestHeartbeatInputSchema,
  ResolveHeartbeatInputSchema,
  SetBudgetInputSchema,
  SetGoalInputSchema,
  UpdateAgentInputSchema,
  COMPANY_STATE_VERSION,
  type ActivityActor,
  type ActivityEntry,
  type ActivityKind,
  type AgentMember,
  type Budget,
  type CompanyState,
  type Goal,
  type Heartbeat,
  type Organization,
  type SpendRecord
} from './schemas'
import { CompanyStore, CompanyStoreError } from './store'
import { reportingTreeProblems, type TreeProblemCode } from './tree'
import { heartbeatRetryAt, selectDueHeartbeats } from './heartbeat'
import type { CompanyRuntimePort, HeartbeatDispatchResult } from './ports'
import { newId, nowIso } from '../util'

export type CompanyErrorCode =
  | 'validation/invalid'
  | 'organization/not-found'
  | 'agent/not-found'
  | TreeProblemCode
  | 'goal/not-found'
  | 'goal/parent-not-found'
  | 'goal/owner-not-found'
  | 'goal/cycle'
  | 'budget/invalid-scope'
  | 'budget/limit-below-spend'
  | 'budget/exceeded'
  | 'heartbeat/not-found'
  | 'heartbeat/agent-not-found'
  | 'heartbeat/invalid-state'

export interface CompanyFailure {
  ok: false
  code: CompanyErrorCode
  message: string
  details?: Record<string, unknown>
}

export type CompanyResult<T> = { ok: true; value: T } | CompanyFailure

function ok<T>(value: T): CompanyResult<T> {
  return { ok: true, value }
}

function fail(code: CompanyErrorCode, message: string, details?: Record<string, unknown>): CompanyFailure {
  return details ? { ok: false, code, message, details } : { ok: false, code, message }
}

function invalid(error: z.ZodError): CompanyFailure {
  const message = error.issues
    .map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
    .join('; ')
  return { ok: false, code: 'validation/invalid', message }
}

function formatCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`
}

function normalizeCapabilities(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))]
}

export interface SpendResult {
  spend: SpendRecord
  budgets: Budget[]
  /** True when an idempotency key matched an earlier spend and nothing moved. */
  replayed: boolean
}

export interface HeartbeatDispatchReport {
  selected: Heartbeat[]
  dispatched: Array<{ heartbeatId: string; agentId: string; runId: string | null; approvalId: string | null }>
  refused: Array<{ heartbeatId: string; agentId: string; reason: string }>
  /** Selected wakes that were not handed anywhere because no runtime is attached. */
  pending: Heartbeat[]
}

export interface CompanyServiceOptions {
  store: CompanyStore
  runtime?: CompanyRuntimePort
  /** ISO clock, injectable for deterministic tests. */
  clock?: () => string
  /** Id minting, injectable for deterministic tests. */
  idFactory?: (prefix: string) => string
}

/** Bounds and the last gate before a wake is handed to the runtime. */
export interface HeartbeatDispatchOptions {
  /** At most this many wakes leave in one call. */
  maxPerTick?: number
  /** A wake with this many refused attempts is parked (stays queued, not selected). */
  maxAttempts?: number
  /**
   * The control plane's own last word: kill switch, budget, tenant status.
   * A refusal is recorded as a heartbeat refusal (attempt counted, retry
   * deferred), exactly like a runtime refusal - never a silent skip.
   */
  admit?: (heartbeat: Heartbeat, agent: AgentMember) => { accepted: true } | { accepted: false; reason: string }
}

export class CompanyService {
  private readonly store: CompanyStore
  private runtime: CompanyRuntimePort | undefined
  private readonly clock: () => string
  private readonly idFactory: (prefix: string) => string

  constructor(options: CompanyServiceOptions) {
    this.store = options.store
    this.runtime = options.runtime
    this.clock = options.clock ?? nowIso
    this.idFactory = options.idFactory ?? newId
  }

  /** Attach or detach the runtime adapter; the control plane works without one. */
  setRuntime(runtime: CompanyRuntimePort | undefined): void {
    this.runtime = runtime
  }

  private record(
    draft: CompanyState,
    now: string,
    kind: ActivityKind,
    summary: string,
    options: { actor?: ActivityActor; details?: Record<string, string> } = {}
  ): void {
    draft.activity.push({
      id: this.idFactory('act'),
      organizationId: draft.organization.id,
      at: now,
      kind,
      actor: options.actor ?? { kind: 'system', id: null },
      summary,
      details: options.details ?? {}
    })
  }

  private mutate<T>(
    organizationId: string,
    change: (draft: CompanyState, now: string) => { result: CompanyResult<T>; changed: boolean }
  ): Promise<CompanyResult<T>> {
    return this.store
      .update(organizationId, (draft) => {
        const now = this.clock()
        const outcome = change(draft, now)
        if (outcome.changed) draft.updatedAt = now
        return outcome
      })
      .catch((error: unknown) => {
        if (error instanceof CompanyStoreError && error.code === 'organization/not-found') {
          return fail('organization/not-found', error.message)
        }
        throw error
      })
  }

  /* ── organizations ─────────────────────────────────────────────────────── */

  async createOrganization(input: unknown): Promise<CompanyResult<Organization>> {
    const parsed = CreateOrganizationInputSchema.safeParse(input)
    if (!parsed.success) return invalid(parsed.error)
    const now = this.clock()
    const organization: Organization = {
      id: this.idFactory('org'),
      name: parsed.data.name,
      ...(parsed.data.description ? { description: parsed.data.description } : {}),
      status: 'active',
      createdAt: now,
      updatedAt: now
    }
    const state: CompanyState = {
      version: COMPANY_STATE_VERSION,
      organization,
      agents: [],
      goals: [],
      budgets: [],
      heartbeats: [],
      spends: [],
      activity: [],
      updatedAt: now
    }
    this.record(state, now, 'organization.created', `Organization "${organization.name}" created.`, {
      details: { organizationId: organization.id }
    })
    await this.store.create(state)
    return ok(organization)
  }

  async getOrganization(organizationId: string): Promise<Organization | null> {
    return (await this.store.get(organizationId))?.organization ?? null
  }

  async listOrganizations(): Promise<Organization[]> {
    return this.store.list()
  }

  /* ── agents ────────────────────────────────────────────────────────────── */

  async listAgents(organizationId: string): Promise<AgentMember[]> {
    return (await this.store.get(organizationId))?.agents ?? []
  }

  async getAgent(organizationId: string, agentId: string): Promise<AgentMember | null> {
    const state = await this.store.get(organizationId)
    return state?.agents.find((agent) => agent.id === agentId) ?? null
  }

  async addAgent(organizationId: string, input: unknown): Promise<CompanyResult<AgentMember>> {
    const parsed = AddAgentInputSchema.safeParse(input)
    if (!parsed.success) return invalid(parsed.error)
    return this.mutate(organizationId, (draft, now) => {
      const data = parsed.data
      const agent: AgentMember = {
        id: this.idFactory('agt'),
        organizationId,
        name: data.name,
        role: data.role,
        title: data.title ?? data.role,
        reportsTo: data.reportsTo ?? null,
        capabilities: normalizeCapabilities(data.capabilities),
        status: data.status,
        createdAt: now,
        updatedAt: now
      }
      const problem = reportingTreeProblems([...draft.agents, agent])[0]
      if (problem) return { result: fail(problem.code, problem.message), changed: false }
      draft.agents.push(agent)
      this.record(draft, now, 'agent.added', `Agent "${agent.name}" added as ${agent.title}.`, {
        details: { agentId: agent.id, reportsTo: agent.reportsTo ?? '' }
      })
      return { result: ok(agent), changed: true }
    })
  }

  async updateAgent(organizationId: string, agentId: string, patch: unknown): Promise<CompanyResult<AgentMember>> {
    const parsed = UpdateAgentInputSchema.safeParse(patch)
    if (!parsed.success) return invalid(parsed.error)
    return this.mutate(organizationId, (draft, now) => {
      const index = draft.agents.findIndex((agent) => agent.id === agentId)
      if (index === -1) return { result: fail('agent/not-found', `Agent "${agentId}" does not exist in this organization.`), changed: false }
      const prior = draft.agents[index]
      const data = parsed.data
      const next: AgentMember = { ...prior, updatedAt: now }
      if (data.name !== undefined) next.name = data.name
      if (data.role !== undefined) next.role = data.role
      if (data.title !== undefined) next.title = data.title
      if (data.reportsTo !== undefined) next.reportsTo = data.reportsTo
      if (data.capabilities !== undefined) next.capabilities = normalizeCapabilities(data.capabilities)
      if (data.status !== undefined) next.status = data.status
      const candidate = draft.agents.map((agent, position) => (position === index ? next : agent))
      const problem = reportingTreeProblems(candidate)[0]
      if (problem) return { result: fail(problem.code, problem.message), changed: false }
      draft.agents[index] = next
      this.record(draft, now, 'agent.updated', `Agent "${next.name}" updated.`, {
        details: { agentId: next.id, fields: Object.keys(data).sort().join(',') }
      })
      return { result: ok(next), changed: true }
    })
  }

  /* ── goals ─────────────────────────────────────────────────────────────── */

  async listGoals(organizationId: string): Promise<Goal[]> {
    return (await this.store.get(organizationId))?.goals ?? []
  }

  /**
   * Create a goal, or replace the fields of an existing one when `id` is
   * supplied. Omitted optional fields keep their previous value on update.
   */
  async setGoal(organizationId: string, input: unknown): Promise<CompanyResult<Goal>> {
    const parsed = SetGoalInputSchema.safeParse(input)
    if (!parsed.success) return invalid(parsed.error)
    return this.mutate(organizationId, (draft, now) => {
      const data = parsed.data
      const index = data.id ? draft.goals.findIndex((goal) => goal.id === data.id) : -1
      if (data.id && index === -1) {
        return { result: fail('goal/not-found', `Goal "${data.id}" does not exist in this organization.`), changed: false }
      }
      const prior = index >= 0 ? draft.goals[index] : null
      const goalId = data.id ?? this.idFactory('goal')
      const parentId = data.parentId !== undefined ? data.parentId : (prior?.parentId ?? null)
      const ownerAgentId = data.ownerAgentId !== undefined ? data.ownerAgentId : (prior?.ownerAgentId ?? null)
      const description = data.description !== undefined ? data.description : prior?.description

      if (parentId !== null) {
        if (parentId === goalId) {
          return { result: fail('goal/cycle', 'A goal cannot be its own parent.'), changed: false }
        }
        if (!draft.goals.some((goal) => goal.id === parentId)) {
          return { result: fail('goal/parent-not-found', `Parent goal "${parentId}" does not exist in this organization.`), changed: false }
        }
        const seen = new Set<string>()
        let cursor: string | null = parentId
        while (cursor !== null && !seen.has(cursor)) {
          if (cursor === goalId) {
            return { result: fail('goal/cycle', `Goal "${goalId}" would become a descendant of itself.`), changed: false }
          }
          seen.add(cursor)
          cursor = draft.goals.find((goal) => goal.id === cursor)?.parentId ?? null
        }
      }
      if (ownerAgentId !== null && !draft.agents.some((agent) => agent.id === ownerAgentId)) {
        return { result: fail('goal/owner-not-found', `Owner agent "${ownerAgentId}" does not exist in this organization.`), changed: false }
      }

      const goal: Goal = {
        id: goalId,
        organizationId,
        title: data.title,
        ...(description !== undefined ? { description } : {}),
        level: data.level ?? prior?.level ?? 'company',
        status: data.status ?? prior?.status ?? 'planned',
        parentId,
        ownerAgentId,
        createdAt: prior?.createdAt ?? now,
        updatedAt: now
      }
      if (index >= 0) draft.goals[index] = goal
      else draft.goals.push(goal)
      this.record(draft, now, 'goal.set', `Goal "${goal.title}" ${index >= 0 ? 'updated' : 'created'}.`, {
        details: { goalId: goal.id, level: goal.level, status: goal.status }
      })
      return { result: ok(goal), changed: true }
    })
  }

  /* ── budgets and spend ─────────────────────────────────────────────────── */

  async listBudgets(organizationId: string): Promise<Budget[]> {
    return (await this.store.get(organizationId))?.budgets ?? []
  }

  async listSpends(organizationId: string): Promise<SpendRecord[]> {
    return (await this.store.get(organizationId))?.spends ?? []
  }

  /** Create or raise/lower the single budget for a scope. */
  async setBudget(organizationId: string, input: unknown): Promise<CompanyResult<Budget>> {
    const parsed = SetBudgetInputSchema.safeParse(input)
    if (!parsed.success) return invalid(parsed.error)
    return this.mutate(organizationId, (draft, now) => {
      const data = parsed.data
      if (data.scope === 'company' && data.scopeId !== undefined && data.scopeId !== organizationId) {
        return { result: fail('budget/invalid-scope', 'A company budget is scoped to its own organization.'), changed: false }
      }
      const scopeId = data.scope === 'company' ? organizationId : data.scopeId
      if (!scopeId) {
        return { result: fail('budget/invalid-scope', `A ${data.scope} budget needs a scope id.`), changed: false }
      }
      if (data.scope === 'agent' && !draft.agents.some((agent) => agent.id === scopeId)) {
        return { result: fail('budget/invalid-scope', `Agent "${scopeId}" does not exist in this organization.`), changed: false }
      }
      const existing = draft.budgets.find((budget) => budget.scope === data.scope && budget.scopeId === scopeId)
      if (existing) {
        if (data.limitCents < existing.spentCents) {
          return {
            result: fail(
              'budget/limit-below-spend',
              `Cannot lower the ${data.scope} limit to ${formatCents(data.limitCents)} below the ${formatCents(existing.spentCents)} already spent.`
            ),
            changed: false
          }
        }
        existing.limitCents = data.limitCents
        existing.updatedAt = now
        this.record(draft, now, 'budget.set', `${data.scope} budget limit set to ${formatCents(data.limitCents)}.`, {
          details: { budgetId: existing.id, scope: existing.scope, scopeId: existing.scopeId }
        })
        return { result: ok(existing), changed: true }
      }
      const budget: Budget = {
        id: this.idFactory('budget'),
        organizationId,
        scope: data.scope,
        scopeId,
        limitCents: data.limitCents,
        spentCents: 0,
        createdAt: now,
        updatedAt: now
      }
      draft.budgets.push(budget)
      this.record(draft, now, 'budget.set', `${data.scope} budget of ${formatCents(data.limitCents)} created.`, {
        details: { budgetId: budget.id, scope: budget.scope, scopeId: budget.scopeId }
      })
      return { result: ok(budget), changed: true }
    })
  }

  /**
   * Charge one spend against every budget that covers it: the company budget
   * always, plus the agent's and project's when named and budgeted. Any budget
   * that would go over refuses the whole spend - nothing is partially charged.
   */
  async recordSpend(organizationId: string, input: unknown): Promise<CompanyResult<SpendResult>> {
    const parsed = RecordSpendInputSchema.safeParse(input)
    if (!parsed.success) return invalid(parsed.error)
    return this.mutate(organizationId, (draft, now) => {
      const data = parsed.data
      if (data.agentId && !draft.agents.some((agent) => agent.id === data.agentId)) {
        return { result: fail('agent/not-found', `Agent "${data.agentId}" does not exist in this organization.`), changed: false }
      }
      if (data.idempotencyKey) {
        const replay = draft.spends.find((spend) => spend.idempotencyKey === data.idempotencyKey)
        if (replay) {
          const budgets = draft.budgets.filter((budget) => replay.budgetIds.includes(budget.id))
          return { result: ok<SpendResult>({ spend: replay, budgets, replayed: true }), changed: false }
        }
      }
      const applicable = draft.budgets.filter(
        (budget) =>
          budget.scope === 'company' ||
          (budget.scope === 'agent' && data.agentId !== undefined && budget.scopeId === data.agentId) ||
          (budget.scope === 'project' && data.projectId !== undefined && budget.scopeId === data.projectId)
      )
      const over = applicable.filter((budget) => budget.spentCents + data.amountCents > budget.limitCents)
      if (over.length > 0) {
        this.record(
          draft,
          now,
          'spend.refused',
          `Spend of ${formatCents(data.amountCents)} refused: over budget.`,
          {
            details: {
              amountCents: String(data.amountCents),
              budgets: over.map((budget) => `${budget.scope}:${budget.scopeId}`).join(',')
            }
          }
        )
        return {
          result: fail('budget/exceeded', `A spend of ${formatCents(data.amountCents)} would exceed ${over.map((budget) => `${budget.scope} budget ${formatCents(budget.limitCents)} (spent ${formatCents(budget.spentCents)})`).join(' and ')}.`, {
            budgets: over.map((budget) => ({
              id: budget.id,
              scope: budget.scope,
              scopeId: budget.scopeId,
              limitCents: budget.limitCents,
              spentCents: budget.spentCents,
              requestedCents: data.amountCents
            }))
          }),
          changed: true
        }
      }
      for (const budget of applicable) {
        budget.spentCents += data.amountCents
        budget.updatedAt = now
      }
      const spend: SpendRecord = {
        id: this.idFactory('spend'),
        organizationId,
        amountCents: data.amountCents,
        reason: data.reason,
        agentId: data.agentId ?? null,
        projectId: data.projectId ?? null,
        budgetIds: applicable.map((budget) => budget.id),
        idempotencyKey: data.idempotencyKey ?? null,
        at: now
      }
      draft.spends.push(spend)
      this.record(draft, now, 'spend.recorded', `Spent ${formatCents(spend.amountCents)}: ${spend.reason}`, {
        details: {
          spendId: spend.id,
          agentId: spend.agentId ?? '',
          projectId: spend.projectId ?? '',
          budgetIds: spend.budgetIds.join(',')
        }
      })
      return { result: ok<SpendResult>({ spend, budgets: applicable, replayed: false }), changed: true }
    })
  }

  /* ── heartbeats ────────────────────────────────────────────────────────── */

  async listHeartbeats(organizationId: string): Promise<Heartbeat[]> {
    return (await this.store.get(organizationId))?.heartbeats ?? []
  }

  async requestHeartbeat(organizationId: string, input: unknown): Promise<CompanyResult<Heartbeat>> {
    const parsed = RequestHeartbeatInputSchema.safeParse(input)
    if (!parsed.success) return invalid(parsed.error)
    return this.mutate(organizationId, (draft, now) => {
      const data = parsed.data
      if (!draft.agents.some((agent) => agent.id === data.agentId)) {
        return {
          result: fail('heartbeat/agent-not-found', `Agent "${data.agentId}" does not exist in this organization.`),
          changed: false
        }
      }
      const heartbeat: Heartbeat = {
        id: this.idFactory('hb'),
        organizationId,
        agentId: data.agentId,
        trigger: data.trigger,
        triggerRef: data.triggerRef ?? null,
        detail: data.detail ?? null,
        status: 'queued',
        scheduledFor: data.scheduledFor ?? null,
        attempts: 0,
        runId: null,
        approvalId: null,
        result: null,
        createdAt: now,
        updatedAt: now,
        dispatchedAt: null,
        finishedAt: null
      }
      draft.heartbeats.push(heartbeat)
      this.record(draft, now, 'heartbeat.requested', `Heartbeat requested for agent "${heartbeat.agentId}" (${heartbeat.trigger}).`, {
        details: {
          heartbeatId: heartbeat.id,
          agentId: heartbeat.agentId,
          trigger: heartbeat.trigger,
          triggerRef: heartbeat.triggerRef ?? ''
        }
      })
      return { result: ok(heartbeat), changed: true }
    })
  }

  /** The wakes a tick would hand to the runtime, without dispatching them. */
  async dueHeartbeats(
    organizationId: string,
    now: string = this.clock(),
    options: Pick<HeartbeatDispatchOptions, 'maxPerTick' | 'maxAttempts'> = {}
  ): Promise<Heartbeat[]> {
    const state = await this.store.get(organizationId)
    if (!state) return []
    return selectDueHeartbeats(state.heartbeats, {
      now,
      agents: state.agents,
      maxPerTick: options.maxPerTick,
      maxAttempts: options.maxAttempts
    })
  }

  /**
   * Hand the due wakes to the runtime adapter, one call per selected heartbeat.
   * A refusal keeps the heartbeat queued with its attempt counted and its next
   * try deferred; an accepted one becomes `dispatched` and carries the
   * runtime's run id.
   */
  async dispatchDue(
    organizationId: string,
    now: string = this.clock(),
    options: HeartbeatDispatchOptions = {}
  ): Promise<HeartbeatDispatchReport> {
    const state = await this.store.get(organizationId)
    if (!state) return { selected: [], dispatched: [], refused: [], pending: [] }
    const selected = selectDueHeartbeats(state.heartbeats, {
      now,
      agents: state.agents,
      maxPerTick: options.maxPerTick,
      maxAttempts: options.maxAttempts
    })
    if (selected.length === 0) return { selected: [], dispatched: [], refused: [], pending: [] }
    if (!this.runtime) return { selected, dispatched: [], refused: [], pending: selected }

    const runtime = this.runtime
    const outcomes: Array<{ heartbeat: Heartbeat; result: HeartbeatDispatchResult }> = []
    for (const heartbeat of selected) {
      const agent = state.agents.find((member) => member.id === heartbeat.agentId)
      if (!agent) continue
      const admission = options.admit?.(heartbeat, agent)
      if (admission && !admission.accepted) {
        outcomes.push({ heartbeat, result: { accepted: false, reason: admission.reason } })
        continue
      }
      try {
        const result = await runtime.dispatchHeartbeat({
          organizationId,
          heartbeatId: heartbeat.id,
          agent: {
            id: agent.id,
            name: agent.name,
            role: agent.role,
            title: agent.title,
            capabilities: [...agent.capabilities]
          },
          trigger: heartbeat.trigger,
          triggerRef: heartbeat.triggerRef,
          detail: heartbeat.detail
        })
        outcomes.push({ heartbeat, result })
      } catch (error) {
        outcomes.push({
          heartbeat,
          result: {
            accepted: false,
            reason: error instanceof Error ? error.message : 'The agent runtime threw while dispatching.'
          }
        })
      }
    }

    const settled = await this.store.update(organizationId, (draft) => {
      const dispatched: HeartbeatDispatchReport['dispatched'] = []
      const refused: HeartbeatDispatchReport['refused'] = []
      let changed = false
      for (const outcome of outcomes) {
        const live = draft.heartbeats.find((heartbeat) => heartbeat.id === outcome.heartbeat.id)
        if (!live || live.status !== 'queued') continue
        live.attempts += 1
        live.updatedAt = now
        if (outcome.result.accepted) {
          live.status = 'dispatched'
          live.runId = outcome.result.runId ?? null
          live.approvalId = outcome.result.approvalId ?? null
          live.dispatchedAt = now
          this.record(draft, now, 'heartbeat.dispatched', `Heartbeat for "${live.agentId}" dispatched (${live.trigger}).`, {
            details: {
              heartbeatId: live.id,
              agentId: live.agentId,
              trigger: live.trigger,
              runId: live.runId ?? '',
              approvalId: live.approvalId ?? ''
            }
          })
          dispatched.push({
            heartbeatId: live.id,
            agentId: live.agentId,
            runId: live.runId,
            approvalId: live.approvalId
          })
        } else {
          const reason = outcome.result.reason ?? 'The agent runtime declined the heartbeat.'
          // Back off instead of re-selecting the same wake on the next tick.
          live.scheduledFor = heartbeatRetryAt(now, live.attempts)
          this.record(draft, now, 'heartbeat.refused', `Heartbeat for "${live.agentId}" refused: ${reason}`, {
            details: { heartbeatId: live.id, agentId: live.agentId, trigger: live.trigger }
          })
          refused.push({ heartbeatId: live.id, agentId: live.agentId, reason })
        }
        changed = true
      }
      if (changed) draft.updatedAt = now
      return { result: { dispatched, refused }, changed }
    })
    return { selected, pending: [], ...settled }
  }

  /**
   * Close a heartbeat that the runtime finished (or that an operator cancels).
   * A queued heartbeat can only be cancelled; only a dispatched one can
   * complete or fail.
   */
  async resolveHeartbeat(
    organizationId: string,
    heartbeatId: string,
    input: unknown
  ): Promise<CompanyResult<Heartbeat>> {
    const parsed = ResolveHeartbeatInputSchema.safeParse(input)
    if (!parsed.success) return invalid(parsed.error)
    return this.mutate(organizationId, (draft, now) => {
      const heartbeat = draft.heartbeats.find((candidate) => candidate.id === heartbeatId)
      if (!heartbeat) {
        return { result: fail('heartbeat/not-found', `Heartbeat "${heartbeatId}" does not exist in this organization.`), changed: false }
      }
      if (heartbeat.status !== 'queued' && heartbeat.status !== 'dispatched') {
        return { result: fail('heartbeat/invalid-state', `Heartbeat "${heartbeatId}" is already ${heartbeat.status}.`), changed: false }
      }
      if (heartbeat.status === 'queued' && parsed.data.status !== 'cancelled') {
        return { result: fail('heartbeat/invalid-state', 'A queued heartbeat can only be cancelled; dispatch it first.'), changed: false }
      }
      heartbeat.status = parsed.data.status
      heartbeat.result = parsed.data.result ?? null
      heartbeat.finishedAt = now
      heartbeat.updatedAt = now
      this.record(draft, now, 'heartbeat.resolved', `Heartbeat for "${heartbeat.agentId}" ${parsed.data.status}.`, {
        details: { heartbeatId: heartbeat.id, agentId: heartbeat.agentId, status: heartbeat.status }
      })
      return { result: ok(heartbeat), changed: true }
    })
  }

  /* ── activity ──────────────────────────────────────────────────────────── */

  /**
   * The append-only audit trail, oldest first. `limit` returns the newest
   * entries (still oldest-first among themselves).
   */
  async listActivity(organizationId: string, options: { limit?: number } = {}): Promise<ActivityEntry[]> {
    const state = await this.store.get(organizationId)
    if (!state) return []
    const limit = options.limit !== undefined && options.limit > 0 ? Math.floor(options.limit) : undefined
    return limit === undefined ? state.activity : state.activity.slice(-limit)
  }
}
