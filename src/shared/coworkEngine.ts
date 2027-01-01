/**
 * Serializable surface of the Work engine as the renderer sees it.
 *
 * These are views, not engine internals: every field is a plain JSON value,
 * every permission choice is the engine's own vocabulary, and no path outside
 * the task workspace is ever included in an event summary.
 */

export type CoWorkAgentRunStatus =
  | 'queued'
  | 'planning'
  | 'awaiting_plan_approval'
  | 'executing'
  | 'awaiting_permission'
  | 'compacting'
  | 'verifying'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'interrupted'

export interface CoWorkPermissionView {
  questionId: string
  runId: string
  tool: string
  riskLevel: 'low' | 'medium' | 'high' | 'critical' | string
  consequence: string
  argsPreview: Record<string, unknown>
  options: Array<'allow_once' | 'allow_session' | 'allow_always_rule' | 'deny' | string>
  askedAt: string
}

export interface CoWorkPlanStepView {
  id: string
  title: string
  action: string
  status: string
  riskLevel: string
  rationale?: string
}

export interface CoWorkRunView {
  runId: string | null
  status: CoWorkAgentRunStatus | null
  stepStats: { total: number; done: number; failed: number; skipped: number; running: number }
  replansUsed: number
  costUsd: number
  tokens: { input: number; output: number; cached: number }
  events: number
  grade?: { passed: boolean; score: number }
  plan: CoWorkPlanStepView[]
  assumptions: string[]
  openQuestions: string[]
  pending: CoWorkPermissionView[]
  answer: string | null
  failure: string | null
  createdAt: string | null
  updatedAt: string | null
}

/** A live run event pushed to subscribed renderers (trace view). */
export interface CoworkRunLiveEvent extends CoWorkTraceEvent {
  taskId: string
}

export interface CoWorkTraceEvent {
  id: string
  seq: number
  type: string
  at: string
  summary: string
  detail?: string
}

export interface CoWorkAgentHealth {
  ok: boolean
  checks: Array<{ name: string; ok: boolean; detail: string }>
  activeRuns: number
  model: { providerId: string; model: string } | null
}

export interface CoWorkPlanEdit {
  assumptions?: string[]
  openQuestions?: string[]
}

export interface CoWorkEnterpriseQuotas {
  maxConcurrentRuns: number
  dailyCostUsd: number
  dailyTokens: number
  retentionDays: number
}

export interface CoWorkEnterpriseCheck {
  id: string
  label: string
  ok: boolean
  detail: string
  critical: boolean
  weight: number
}

export interface CoWorkEnterpriseReadiness {
  ok: boolean
  score: number
  checks: CoWorkEnterpriseCheck[]
  generatedAt: string
}

export interface CoWorkEnterpriseRun {
  runId: string
  goal: string
  status: string
  createdAt: string
  endedAt: string | null
  costUsd: number
  events: number
  pendingApprovals: number
}

export interface CoWorkEnterpriseSnapshot {
  schema: 1
  org: { id: string; name: string }
  workspace: {
    id: string
    root: string
    classification: 'public' | 'internal' | 'confidential' | 'restricted'
  }
  quotas: CoWorkEnterpriseQuotas
  usage: {
    activeRuns: number
    runsToday: number
    runsTotal: number
    completedRuns: number
    failedRuns: number
    successRate: number
    averageDurationMs: number
    costTodayUsd: number
    tokensToday: number
    costTotalUsd: number
    tokensTotal: number
    pendingApprovals: number
  }
  policies: { total: number; enabled: number; packsApplied: number }
  evidence: { exports: number; lastExportedAt: string | null }
  readiness: CoWorkEnterpriseReadiness
  recentRuns: CoWorkEnterpriseRun[]
  generatedAt: string
}

export interface CoWorkEnterprisePack {
  id: string
  name: string
  description: string
  version: string
  installed: boolean
  installedAt: string | null
  policyNames: string[]
}

export interface CoWorkEvidenceExport {
  runId: string
  path: string
  realPath: string
  sha256: string
  signature: string
  signingKeyId: string
  bytes: number
  createdAt: string
  eventCount: number
  approvalCount: number
  artifactCount: number
  policyCount: number
}
