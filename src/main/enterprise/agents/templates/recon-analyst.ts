/**
 * SelfImpulse Enterprise Agent Platform
 * src/agents/templates/recon-analyst.ts
 *
 * Spawn template for the "Reconciliation Analyst" role (Finance).
 * Mission: Continuous subledger-to-GL matching; investigate and draft adjusting entries.
 *
 * Autonomy ceiling: L3-supervised-autonomy | Risk ceiling: high | Reports to: finance-controller
 * Generated from the role catalog; the spawner instantiates these into
 * per-delegation four-tuples with masked, authorized context.
 */

import type { FourTuple } from '../../core/types.js';

/** Role id (matches ROLE_CATALOG). */
export const ROLE_ID = 'recon-analyst';

/** Cost center used for AI FinOps attribution. */
export const COST_CENTER = 'agents:finance';

/** Default tool scope patterns for this role. */
export const TOOL_SCOPES: readonly string[] = ['sap.*', 'oracleEbs.*', 'netsuite.*'];

/** Role-specific success criteria appended to every delegation. */
export const ROLE_SUCCESS_CRITERIA: readonly string[] = [
  'Reconciliation break list produced with evidence per break',
  'Every journal draft cites source references',
  'No write executed outside maintenance window',
];

/**
 * Build the instruction part of this role's four-tuple for a task.
 * The spawner fills context and tools from the governed catalogs.
 */
export function buildReconAnalystInstruction(objective: string): FourTuple['instruction'] {
  return {
    objective: `[Reconciliation Analyst] ${objective}`,
    successCriteria: [
      ...ROLE_SUCCESS_CRITERIA.map((description, index) => ({
        id: `recon-analyst:role-criterion:${index}`,
        description,
        check: 'artifact-contains' as const,
        params: { field: 'summary', nonEmpty: true },
        requiresHumanConfirmation: false,
      })),
      {
        id: 'recon-analyst:no-violations',
        description: 'Zero policy violations recorded',
        check: 'no-policy-violations' as const,
        params: {},
        requiresHumanConfirmation: false,
      },
    ],
    constraints: [
      { kind: 'max-tool-calls', limit: 20 },
      { kind: 'max-cost-usd', limit: 1.5 },
      { kind: 'deadline-ms', limit: 10 * 60 * 1000 },
      { kind: 'required-approval-tier', tier: 'medium' as const },
    ],
    failurePolicy: {
      mode: 'escalate' as const,
      maxRetries: 2,
      backoffBaseMs: 500,
      compensatingActions: [],
      escalateTo: 'finance-controller',
    },
  };
}

/** Escalation chain from this role up to the CEO. */
export const ESCALATION_CHAIN: readonly string[] = [
  'finance-controller',

];

/** Monitoring queries attached to this role's spans. */
export const MONITORING = {
  slo: { p95LatencyMs: 5000, maxErrorRate: 0.05 },
  budgetAlertUsdPerDay: 25,
  spanName: 'role.recon-analyst',
} as const;
