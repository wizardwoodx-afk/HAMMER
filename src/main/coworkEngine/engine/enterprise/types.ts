/**
 * Enterprise control-plane contracts.
 *
 * The Work engine already enforces policy, permissions, budgets and an
 * event ledger. These types add the organisation layer around that runtime:
 * tenant identity, workspace classification, quotas, policy packs, evidence
 * exports and a readiness score an operator can act on.
 */

export type DataClassification = "public" | "internal" | "confidential" | "restricted";

export interface EnterpriseQuotas {
  /** Concurrent engine runs allowed for this organisation/workspace. */
  maxConcurrentRuns: number;
  /** Daily model spend ceiling in USD. 0 disables the ceiling. */
  dailyCostUsd: number;
  /** Daily token ceiling. 0 disables the ceiling. */
  dailyTokens: number;
  /** Days to keep exported evidence bundles. */
  retentionDays: number;
}

export interface EnterpriseConfig {
  orgId: string;
  orgName: string;
  workspaceId: string;
  dataClassification: DataClassification;
  quotas: EnterpriseQuotas;
  /** Roles that may answer an enterprise approval question. */
  approverRoles: string[];
  /** Directory for enterprise state and evidence (virtual engine path). */
  dir?: string;
}

export interface EnterpriseReadinessCheck {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
  /** Critical checks fail the readiness verdict even if the score is high. */
  critical: boolean;
  weight: number;
}

export interface EnterpriseReadiness {
  ok: boolean;
  score: number;
  checks: EnterpriseReadinessCheck[];
  generatedAt: string;
}

export interface EnterpriseUsage {
  activeRuns: number;
  runsToday: number;
  runsTotal: number;
  completedRuns: number;
  failedRuns: number;
  successRate: number;
  averageDurationMs: number;
  costTodayUsd: number;
  tokensToday: number;
  costTotalUsd: number;
  tokensTotal: number;
  pendingApprovals: number;
}

export interface EnterpriseRunRow {
  runId: string;
  goal: string;
  status: string;
  createdAt: string;
  endedAt: string | null;
  costUsd: number;
  events: number;
  pendingApprovals: number;
}

export interface EnterpriseSnapshot {
  schema: 1;
  org: { id: string; name: string };
  workspace: {
    id: string;
    root: string;
    classification: DataClassification;
  };
  quotas: EnterpriseQuotas;
  usage: EnterpriseUsage;
  policies: { total: number; enabled: number; packsApplied: number };
  evidence: { exports: number; lastExportedAt: string | null };
  readiness: EnterpriseReadiness;
  recentRuns: EnterpriseRunRow[];
  generatedAt: string;
}

export interface EnterprisePolicyPack {
  id: string;
  name: string;
  description: string;
  version: string;
  installed: boolean;
  installedAt: string | null;
  policyNames: string[];
}

export interface EnterprisePackApplyResult {
  packId: string;
  applied: string[];
  skipped: string[];
  appliedAt: string;
}

export interface EnterpriseEvidenceExport {
  runId: string;
  path: string;
  sha256: string;
  signature: string;
  signingKeyId: string;
  bytes: number;
  createdAt: string;
  eventCount: number;
  approvalCount: number;
  artifactCount: number;
  policyCount: number;
}

export interface EnterpriseAdmission {
  ok: true;
  activeRuns: number;
  costTodayUsd: number;
  tokensToday: number;
}
