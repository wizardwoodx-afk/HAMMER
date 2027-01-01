/**
 * Explicit durable workflow state machine, version pinning checks, and
 * bounded wake-context builder so resumed runs never replay days of raw logs.
 */
import {
  DurableExecutionError,
  LEGAL_TRANSITIONS,
  PARKED_STATES,
  TERMINAL_STATES,
  type ApprovalRecord,
  type DurableRunState,
  type DurableTimerRecord,
  type RunBudgetRecord,
  type WakeContext,
  type WorkflowCheckpointRecord,
  type WorkflowJournalRecord,
  type WorkflowRunRecord
} from './types'

export function isTerminalState(state: DurableRunState): boolean {
  return TERMINAL_STATES.includes(state)
}

export function isParkedState(state: DurableRunState): boolean {
  return PARKED_STATES.includes(state)
}

export function isLegalTransition(from: DurableRunState, to: DurableRunState): boolean {
  return LEGAL_TRANSITIONS[from].includes(to)
}

export function assertLegalTransition(from: DurableRunState, to: DurableRunState): void {
  if (!isLegalTransition(from, to)) {
    throw new DurableExecutionError(
      'INVALID_TRANSITION',
      `Illegal durable workflow transition: ${from} -> ${to}`,
      { from, to, allowed: LEGAL_TRANSITIONS[from] }
    )
  }
}

/**
 * Ensures a parked or in-flight run stays pinned to its original workflow
 * version (e.g. `@v1`) and never silently replays mid-step under `@v2`.
 */
export function assertPinnedWorkflowVersion(
  pinnedVersion: string,
  requestedVersion: string,
  runId?: string
): void {
  if (pinnedVersion !== requestedVersion) {
    throw new DurableExecutionError(
      'WORKFLOW_VERSION_MISMATCH',
      `Workflow run${runId ? ` "${runId}"` : ''} is pinned to "${pinnedVersion}" and cannot execute under "${requestedVersion}"`,
      { runId, pinnedVersion, requestedVersion }
    )
  }
}

export interface BuildWakeContextInput {
  run: WorkflowRunRecord
  checkpoint: WorkflowCheckpointRecord | null
  recentJournalEntries: readonly WorkflowJournalRecord[]
  totalJournalCount?: number
  pendingApprovals?: readonly ApprovalRecord[]
  pendingTimers?: readonly DurableTimerRecord[]
  budget?: RunBudgetRecord | null
  maxJournalEntries?: number
  maxSummaryChars?: number
  maxCheckpointBytes?: number
  now?: number
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  if (maxChars <= 3) return text.slice(0, maxChars)
  return text.slice(0, maxChars - 3) + '...'
}

function boundCheckpointData(
  data: Record<string, unknown>,
  maxBytes: number
): Record<string, unknown> {
  const serialized = JSON.stringify(data)
  if (Buffer.byteLength(serialized, 'utf8') <= maxBytes) {
    return data
  }
  return {
    __truncated: true,
    originalBytes: Buffer.byteLength(serialized, 'utf8'),
    keys: Object.keys(data).slice(0, 32)
  }
}

/**
 * Builds a fresh, strictly bounded wake context from the latest checkpoint,
 * a small tail of recent journal events, and active approval/timer/budget
 * metadata. Raw historical logs are never replayed into the wake frame.
 */
export function buildWakeContext(input: BuildWakeContextInput): WakeContext {
  const maxJournalEntries = Math.max(0, input.maxJournalEntries ?? 20)
  const maxSummaryChars = Math.max(32, input.maxSummaryChars ?? 240)
  const maxCheckpointBytes = Math.max(256, input.maxCheckpointBytes ?? 16_384)

  const ordered = [...input.recentJournalEntries].sort((a, b) => a.journalSeq - b.journalSeq)
  const kept = maxJournalEntries === 0 ? [] : ordered.slice(-maxJournalEntries)
  const knownTotal = Math.max(input.totalJournalCount ?? ordered.length, ordered.length)
  const truncatedEventCount = Math.max(0, knownTotal - kept.length)

  const checkpointData = input.checkpoint
    ? boundCheckpointData(input.checkpoint.data, maxCheckpointBytes)
    : {}

  const context: Omit<WakeContext, 'contextBytes'> = {
    runId: input.run.runId,
    tenantId: input.run.tenantId,
    workflowName: input.run.workflowName,
    workflowVersion: input.run.workflowVersion,
    state: input.run.state,
    checkpointId: input.checkpoint?.checkpointId ?? input.run.checkpointId,
    checkpointSeq: input.checkpoint?.seq ?? input.run.checkpointSeq,
    checkpointData,
    recentEvents: kept.map((entry) => ({
      journalSeq: entry.journalSeq,
      eventType: entry.eventType,
      fromState: entry.fromState,
      toState: entry.toState,
      stepId: entry.stepId,
      summary: truncateText(entry.summary, maxSummaryChars),
      createdAt: entry.createdAt
    })),
    truncatedEventCount,
    pendingApprovals: (input.pendingApprovals ?? []).map((a) => ({
      approvalId: a.approvalId,
      stepId: a.stepId,
      op: a.op,
      target: a.target,
      status: a.status,
      expiresAt: a.expiresAt,
      originalDeadlineAt: a.originalDeadlineAt
    })),
    pendingTimers: (input.pendingTimers ?? []).map((t) => ({
      timerId: t.timerId,
      kind: t.kind,
      wakeAt: t.wakeAt,
      payloadRef: t.payloadRef
    })),
    budget: input.budget
      ? {
          deadlineAt: input.budget.deadlineAt,
          stepsUsed: input.budget.stepsUsed,
          maxSteps: input.budget.maxSteps,
          tokensUsed: input.budget.tokensUsed,
          maxTokens: input.budget.maxTokens,
          costUsedUsd: input.budget.costUsedUsd,
          maxCostUsd: input.budget.maxCostUsd,
          retriesUsed: input.budget.retriesUsed,
          maxRetries: input.budget.maxRetries,
          breachedAxis: input.budget.breachedAxis
        }
      : null,
    builtAt: input.now ?? Date.now()
  }

  const contextBytes = Buffer.byteLength(JSON.stringify(context), 'utf8')
  return { ...context, contextBytes }
}
