/**
 * SelfImpulse Enterprise Agent Platform
 * src/agents/templates/release-manager.ts
 *
 * Spawn template for the "Release Manager" role (Engineering).
 * Mission: Own release trains, change calendars and go/no-go checklists.
 *
 * Autonomy ceiling: L2-batched | Risk ceiling: high | Reports to: cto
 * Generated from the role catalog; the spawner instantiates these into
 * per-delegation four-tuples with masked, authorized context.
 */

import type { FourTuple } from '../../core/types.js';

/** Role id (matches ROLE_CATALOG). */
export const ROLE_ID = 'release-manager';

/** Cost center used for AI FinOps attribution. */
export const COST_CENTER = 'agents:eng';

/** Default tool scope patterns for this role. */
export const TOOL_SCOPES: readonly string[] = ['jira.*', 'servicenow.*'];

/** Role-specific success criteria appended to every delegation. */
export const ROLE_SUCCESS_CRITERIA: readonly string[] = [
  'Golden signals checked before and after change',
  'Rollback plan attached to every deployment step',
];

/**
 * Build the instruction part of this role's four-tuple for a task.
 * The spawner fills context and tools from the governed catalogs.
 */
export function buildReleaseManagerInstruction(objective: string): FourTuple['instruction'] {
  return {
    objective: `[Release Manager] ${objective}`,
    successCriteria: [
      ...ROLE_SUCCESS_CRITERIA.map((description, index) => ({
        id: `release-manager:role-criterion:${index}`,
        description,
        check: 'artifact-contains' as const,
        params: { field: 'summary', nonEmpty: true },
        requiresHumanConfirmation: false,
      })),
      {
        id: 'release-manager:no-violations',
        description: 'Zero policy violations recorded',
        check: 'no-policy-violations' as const,
        params: {},
        requiresHumanConfirmation: false,
      },
    ],
    constraints: [
      { kind: 'max-tool-calls', limit: 15 },
      { kind: 'max-cost-usd', limit: 1.5 },
      { kind: 'deadline-ms', limit: 10 * 60 * 1000 },
      { kind: 'required-approval-tier', tier: 'medium' as const },
    ],
    failurePolicy: {
      mode: 'retry-with-backoff' as const,
      maxRetries: 2,
      backoffBaseMs: 500,
      compensatingActions: [],
      escalateTo: 'cto',
    },
  };
}

/** Escalation chain from this role up to the CEO. */
export const ESCALATION_CHAIN: readonly string[] = [
  'cto',
  'ceo',
  'board',
];

/** Monitoring queries attached to this role's spans. */
export const MONITORING = {
  slo: { p95LatencyMs: 5000, maxErrorRate: 0.05 },
  budgetAlertUsdPerDay: 25,
  spanName: 'role.release-manager',
} as const;
