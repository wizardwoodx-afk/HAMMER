/**
 * SelfImpulse Enterprise Agent Platform
 * src/api/dtos.ts
 *
 * Request/response DTOs for the operator API. Every mutating request
 * carries the initiating principal (resolved from SSO at the transport
 * layer) so authorization decisions are made per-user, never per-service.
 */

import type {
  AgentIdentity, AuditCategory, AutonomyLevel, Observation,
  ProactiveSignalKind, RiskTier, FinalResult, PlanStep,
} from '../core/types.js';

// --- Workflows -------------------------------------------------------------

export interface StartWorkflowRequest {
  objective: string;
  /** Optional tool/model hints; defaults come from config. */
  modelId?: string;
  budgetUsd?: number;
  deadlineMs?: number;
}

export interface WorkflowStatusResponse {
  threadId: string;
  rootObjective: string;
  planSteps: readonly Pick<PlanStep, 'stepId' | 'description' | 'control' | 'status'>[];
  history: readonly ObservationSummary[];
  costUsd: number;
  startedAtMs: number;
  finished: boolean;
  finalResult: FinalResult | null;
}

export interface ObservationSummary {
  agentId: string;
  taskId: string;
  status: Observation['status'];
  summary: string;
  costUsd: number;
  durationMs: number;
  policyViolations: number;
}

// --- Gates -----------------------------------------------------------------

export interface GateSummaryDto {
  gateId: string;
  toolId: string;
  requiredTier: RiskTier;
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled';
  openedAtMs: number;
  escalateAtMs: number;
  expireAtMs: number;
  rollbackPlanSize: number;
}

export interface DecideGateRequest {
  gateId: string;
  decision: 'approved' | 'rejected' | 'cancelled';
  note: string;
}

// --- Audit -----------------------------------------------------------------

export interface AuditQueryRequest {
  tenantId?: string;
  agentId?: string;
  category?: AuditCategory;
  sinceSequence?: number;
  limit?: number;
}

export interface AuditExportRequest {
  cursor: number;
  maxRecords: number;
}

// --- Proactive -------------------------------------------------------------

export interface SignalIngestRequest {
  kind: ProactiveSignalKind;
  source: string;
  payload: Readonly<Record<string, unknown>>;
  confidence: number;
  tenantId: string;
}

export interface ProactiveCycleRequest {
  tenantId: string;
}

export interface ProactiveOutcomeDto {
  predictionId: string;
  objective: string;
  accepted: boolean;
  rewardScore: number;
  autonomyGranted: AutonomyLevel;
  executed: boolean;
}

export interface AutonomyOverrideRequest {
  predictionId: string;
  override: 'confirm' | 'reject';
}

// --- Connectors / compliance / shadow agents --------------------------------

export interface ConnectorStatsDto {
  connectorId: string;
  routed: number;
  openCircuit: boolean;
}

export interface ComplianceReportDto {
  frameworkId: string;
  frameworkName: string;
  readinessPercent: number;
  implemented: number;
  partial: number;
  notImplemented: number;
  gapCount: number;
}

export interface ShadowFindingDto {
  accountId: string;
  externalName: string;
  source: string;
  verdict: 'managed' | 'unmanaged' | 'overprivileged' | 'orphaned' | 'dormant';
  recommendedAction: string;
}

// --- Agents ----------------------------------------------------------------

export interface AgentInventoryDto {
  agentId: string;
  tier: 'main' | 'sub';
  name: string;
  role: string;
  status: AgentIdentity['status'];
  depth: number;
  parentAgentId: string | null;
  createdAt: string;
}

export interface KillAgentRequest {
  agentId: string;
  reason: string;
}

// --- Config / models ---------------------------------------------------------

export interface ConfigPostureResponse {
  summary: string;
  profile: string;
}

export interface RoutePreviewRequest {
  objective: string;
}

export interface RoutePreviewResponse {
  routedRoleId: string;
  routedDepartment: string;
}
