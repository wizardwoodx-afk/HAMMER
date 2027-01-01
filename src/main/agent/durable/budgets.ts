/**
 * Durable 4-Axis Run Budgets persisted in SQLite (`run_budgets`):
 * (a) Whole-run deadline (separate from approval timers)
 * (b) Step cap + repeated-action loop detector
 * (c) Cumulative token + cost cap that survives crashes
 * (d) Bounded retry counter + escalation signal
 */
import type { DurableControlStore } from './store'
import { DurableExecutionError, type BudgetAxis, type RunBudgetRecord } from './types'

interface RawBudgetRow {
  run_id: string
  tenant_id: string
  deadline_at: number | null
  max_steps: number | null
  steps_used: number
  max_repeated_actions: number | null
  max_tokens: number | null
  tokens_used: number
  max_cost_usd: number | null
  cost_used_usd: number
  max_retries: number | null
  retries_used: number
  loop_window_json: string
  breached_axis: BudgetAxis | null
  updated_at: number
}

function mapBudget(row: RawBudgetRow): RunBudgetRecord {
  return {
    runId: row.run_id,
    tenantId: row.tenant_id,
    deadlineAt: row.deadline_at,
    maxSteps: row.max_steps,
    stepsUsed: row.steps_used,
    maxRepeatedActions: row.max_repeated_actions,
    maxTokens: row.max_tokens,
    tokensUsed: row.tokens_used,
    maxCostUsd: row.max_cost_usd,
    costUsedUsd: row.cost_used_usd,
    maxRetries: row.max_retries,
    retriesUsed: row.retries_used,
    loopWindow: JSON.parse(row.loop_window_json) as string[],
    breachedAxis: row.breached_axis,
    updatedAt: row.updated_at
  }
}

export interface ConfigureBudgetInput {
  runId: string
  deadlineAt?: number | null
  maxSteps?: number | null
  maxRepeatedActions?: number | null
  maxTokens?: number | null
  maxCostUsd?: number | null
  maxRetries?: number | null
}

const LOOP_WINDOW_MAX_SIZE = 50

export class BudgetManager {
  constructor(private readonly store: DurableControlStore) {}

  configureBudget(input: ConfigureBudgetInput): RunBudgetRecord {
    const run = this.store.requireRun(input.runId)
    const now = this.store.now()
    const existing = this.getBudget(input.runId)

    if (!existing) {
      this.store.db
        .prepare(
          `INSERT INTO run_budgets (
            run_id, tenant_id, deadline_at, max_steps, steps_used,
            max_repeated_actions, max_tokens, tokens_used, max_cost_usd,
            cost_used_usd, max_retries, retries_used, loop_window_json,
            breached_axis, updated_at
          ) VALUES (?, ?, ?, ?, 0, ?, ?, 0, ?, 0, ?, 0, '[]', NULL, ?)`
        )
        .run(
          run.runId,
          run.tenantId,
          input.deadlineAt ?? run.deadlineAt ?? null,
          input.maxSteps ?? null,
          input.maxRepeatedActions ?? null,
          input.maxTokens ?? null,
          input.maxCostUsd ?? null,
          input.maxRetries ?? null,
          now
        )
    } else {
      this.store.db
        .prepare(
          `UPDATE run_budgets
           SET deadline_at = ?, max_steps = ?, max_repeated_actions = ?,
               max_tokens = ?, max_cost_usd = ?, max_retries = ?, updated_at = ?
           WHERE run_id = ?`
        )
        .run(
          input.deadlineAt !== undefined ? input.deadlineAt : existing.deadlineAt,
          input.maxSteps !== undefined ? input.maxSteps : existing.maxSteps,
          input.maxRepeatedActions !== undefined
            ? input.maxRepeatedActions
            : existing.maxRepeatedActions,
          input.maxTokens !== undefined ? input.maxTokens : existing.maxTokens,
          input.maxCostUsd !== undefined ? input.maxCostUsd : existing.maxCostUsd,
          input.maxRetries !== undefined ? input.maxRetries : existing.maxRetries,
          now,
          input.runId
        )
    }
    return this.getBudget(input.runId)!
  }

  getBudget(runId: string): RunBudgetRecord | null {
    const row = this.store.db
      .prepare(`SELECT * FROM run_budgets WHERE run_id = ?`)
      .get(runId) as RawBudgetRow | undefined
    return row ? mapBudget(row) : null
  }

  private trip(runId: string, axis: BudgetAxis, message: string, details: Record<string, unknown>): never {
    const now = this.store.now()
    this.store.db
      .prepare(`UPDATE run_budgets SET breached_axis = ?, updated_at = ? WHERE run_id = ?`)
      .run(axis, now, runId)
    this.store.incrementMetric('budget_hits', 1)
    this.store.appendJournal({
      runId,
      eventType: 'budget_exceeded',
      summary: message,
      payload: { axis, ...details }
    })
    throw new DurableExecutionError('BUDGET_EXCEEDED', message, { runId, axis, ...details })
  }

  /** Axis (a): Whole-run deadline (separate from approval timers). */
  checkDeadline(runId: string, nowMs?: number): void {
    const budget = this.getBudget(runId)
    const run = this.store.requireRun(runId)
    const deadlineAt = budget?.deadlineAt ?? run.deadlineAt
    if (deadlineAt === null) return
    const now = nowMs ?? this.store.now()
    if (now >= deadlineAt) {
      if (!budget) {
        this.configureBudget({ runId, deadlineAt })
      }
      this.trip(runId, 'deadline', `Whole-run deadline exceeded for "${runId}"`, {
        deadlineAt,
        now
      })
    }
  }

  /** Axis (b): Step cap + repeated-action loop detector. */
  recordStepAndCheckLoop(runId: string, actionFingerprint: string): RunBudgetRecord {
    const budget = this.getBudget(runId) ?? this.configureBudget({ runId })
    const now = this.store.now()
    const nextSteps = budget.stepsUsed + 1
    const nextWindow = [...budget.loopWindow, actionFingerprint].slice(-LOOP_WINDOW_MAX_SIZE)

    this.store.db
      .prepare(
        `UPDATE run_budgets
         SET steps_used = ?, loop_window_json = ?, updated_at = ?
         WHERE run_id = ?`
      )
      .run(nextSteps, JSON.stringify(nextWindow), now, runId)
    this.store.db
      .prepare(`UPDATE workflow_runs SET step_count = ?, updated_at = ? WHERE run_id = ?`)
      .run(nextSteps, now, runId)

    if (budget.maxSteps !== null && nextSteps > budget.maxSteps) {
      this.trip(
        runId,
        'steps',
        `Step cap exceeded for "${runId}": ${nextSteps} > ${budget.maxSteps}`,
        { stepsUsed: nextSteps, maxSteps: budget.maxSteps }
      )
    }

    if (budget.maxRepeatedActions !== null) {
      let occurrences = 0
      for (const entry of nextWindow) {
        if (entry === actionFingerprint) occurrences += 1
      }
      if (occurrences > budget.maxRepeatedActions) {
        this.trip(
          runId,
          'loop',
          `Repeated-action loop detected for "${runId}": "${actionFingerprint}" seen ${occurrences}x > ${budget.maxRepeatedActions}`,
          { actionFingerprint, occurrences, maxRepeatedActions: budget.maxRepeatedActions }
        )
      }
    }

    return this.getBudget(runId)!
  }

  /** Axis (c): Cumulative token + cost cap that survives crashes. */
  recordLlmUsage(runId: string, tokens: number, costUsd: number): RunBudgetRecord {
    const budget = this.getBudget(runId) ?? this.configureBudget({ runId })
    const safeTokens = Math.max(0, Math.floor(tokens))
    const safeCost = Math.max(0, costUsd)
    const nextTokens = budget.tokensUsed + safeTokens
    const nextCost = budget.costUsedUsd + safeCost
    const now = this.store.now()

    this.store.db
      .prepare(
        `UPDATE run_budgets
         SET tokens_used = ?, cost_used_usd = ?, updated_at = ?
         WHERE run_id = ?`
      )
      .run(nextTokens, nextCost, now, runId)

    if (budget.maxTokens !== null && nextTokens > budget.maxTokens) {
      this.trip(
        runId,
        'tokens',
        `Token budget exceeded for "${runId}": ${nextTokens} > ${budget.maxTokens}`,
        { tokensUsed: nextTokens, maxTokens: budget.maxTokens }
      )
    }
    if (budget.maxCostUsd !== null && nextCost > budget.maxCostUsd) {
      this.trip(
        runId,
        'cost',
        `Cost budget exceeded for "${runId}": ${nextCost.toFixed(6)} > ${budget.maxCostUsd.toFixed(6)}`,
        { costUsedUsd: nextCost, maxCostUsd: budget.maxCostUsd }
      )
    }

    return this.getBudget(runId)!
  }

  assertWithinTokenAndCostBudget(runId: string, estimatedTokens = 0, estimatedCostUsd = 0): void {
    const budget = this.getBudget(runId)
    if (!budget) return
    if (budget.maxTokens !== null && budget.tokensUsed + estimatedTokens > budget.maxTokens) {
      this.trip(
        runId,
        'tokens',
        `Projected token budget exceeded for "${runId}": ${budget.tokensUsed + estimatedTokens} > ${budget.maxTokens}`,
        { tokensUsed: budget.tokensUsed, estimatedTokens, maxTokens: budget.maxTokens }
      )
    }
    if (budget.maxCostUsd !== null && budget.costUsedUsd + estimatedCostUsd > budget.maxCostUsd) {
      this.trip(
        runId,
        'cost',
        `Projected cost budget exceeded for "${runId}": ${(budget.costUsedUsd + estimatedCostUsd).toFixed(6)} > ${budget.maxCostUsd.toFixed(6)}`,
        { costUsedUsd: budget.costUsedUsd, estimatedCostUsd, maxCostUsd: budget.maxCostUsd }
      )
    }
  }

  /** Axis (d): Bounded retry counter with escalation signal (`shouldEscalate`). */
  recordRetry(runId: string): RunBudgetRecord {
    const budget = this.getBudget(runId) ?? this.configureBudget({ runId })
    const nextRetries = budget.retriesUsed + 1
    const now = this.store.now()

    this.store.db
      .prepare(`UPDATE run_budgets SET retries_used = ?, updated_at = ? WHERE run_id = ?`)
      .run(nextRetries, now, runId)

    if (budget.maxRetries !== null && nextRetries > budget.maxRetries) {
      this.trip(
        runId,
        'retries',
        `Retry cap exceeded for "${runId}": ${nextRetries} > ${budget.maxRetries}; escalate to human`,
        { retriesUsed: nextRetries, maxRetries: budget.maxRetries, shouldEscalate: true }
      )
    }

    return this.getBudget(runId)!
  }

  resetLoopWindow(runId: string): void {
    this.store.db
      .prepare(`UPDATE run_budgets SET loop_window_json = '[]', updated_at = ? WHERE run_id = ?`)
      .run(this.store.now(), runId)
  }
}
