/**
 * SelfImpulse Enterprise Agent Platform
 * src/agents/templates/legacy-ui-operator.ts
 *
 * Spawn template for the "Legacy UI Operator" role (Engineering).
 * Mission: Operate API-free legacy screens via governed UI automation scripts.
 *
 * Autonomy ceiling: L1-supervised | Risk ceiling: high | Reports to: coo
 * Generated from the role catalog; the spawner instantiates these into
 * per-delegation four-tuples with masked, authorized context.
 */

import type { FourTuple } from '../../core/types.js';

/** Role id (matches ROLE_CATALOG). */
export const ROLE_ID = 'legacy-ui-operator';

/** Cost center used for AI FinOps attribution. */
export const COST_CENTER = 'agents:eng';

/** Default tool scope patterns for this role. */
export const TOOL_SCOPES: readonly string[] = ['sharepoint.*', 'outlook.*'];

/** Role-specific success criteria appended to every delegation. */
export const ROLE_SUCCESS_CRITERIA: readonly string[] = [
  'Golden signals checked before and after change',
  'Rollback plan attached to every deployment step',
];

/**
 * Build the instruction part of this role's four-tuple for a task.
 * The spawner fills context and tools from the governed catalogs.
 */
export function buildLegacyUiOperatorInstruction(objective: string): FourTuple['instruction'] {
  return {
    objective: `[Legacy UI Operator] ${objective}`,
    successCriteria: [
      ...ROLE_SUCCESS_CRITERIA.map((description, index) => ({
        id: `legacy-ui-operator:role-criterion:${index}`,
        description,
        check: 'artifact-contains' as const,
        params: { field: 'summary', nonEmpty: true },
        requiresHumanConfirmation: false,
      })),
      {
        id: 'legacy-ui-operator:no-violations',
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
      escalateTo: 'coo',
    },
  };
}

/** Escalation chain from this role up to the CEO. */
export const ESCALATION_CHAIN: readonly string[] = [
  'coo',
  'ceo',
  'board',
];

/** Monitoring queries attached to this role's spans. */
export const MONITORING = {
  slo: { p95LatencyMs: 5000, maxErrorRate: 0.05 },
  budgetAlertUsdPerDay: 25,
  spanName: 'role.legacy-ui-operator',
} as const;
