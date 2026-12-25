/**
 * SelfImpulse Enterprise Agent Platform
 * src/agents/templates/warehouse-architect.ts
 *
 * Spawn template for the "Warehouse Architect" role (Data).
 * Mission: Model governance, cost-per-query optimization, access tagging.
 *
 * Autonomy ceiling: L2-batched | Risk ceiling: medium | Reports to: cto
 * Generated from the role catalog; the spawner instantiates these into
 * per-delegation four-tuples with masked, authorized context.
 */

import type { FourTuple } from '../../core/types.js';

/** Role id (matches ROLE_CATALOG). */
export const ROLE_ID = 'warehouse-architect';

/** Cost center used for AI FinOps attribution. */
export const COST_CENTER = 'agents:data';

/** Default tool scope patterns for this role. */
export const TOOL_SCOPES: readonly string[] = ['snowflake.*', 'teradata.*', 'msFabric.*'];

/** Role-specific success criteria appended to every delegation. */
export const ROLE_SUCCESS_CRITERIA: readonly string[] = [
  'Freshness and quality gates verified post-run',
  'Schema contracts validated before publish',
];

/**
 * Build the instruction part of this role's four-tuple for a task.
 * The spawner fills context and tools from the governed catalogs.
 */
export function buildWarehouseArchitectInstruction(objective: string): FourTuple['instruction'] {
  return {
    objective: `[Warehouse Architect] ${objective}`,
    successCriteria: [
      ...ROLE_SUCCESS_CRITERIA.map((description, index) => ({
        id: `warehouse-architect:role-criterion:${index}`,
        description,
        check: 'artifact-contains' as const,
        params: { field: 'summary', nonEmpty: true },
        requiresHumanConfirmation: false,
      })),
      {
        id: 'warehouse-architect:no-violations',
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
      mode: 'escalate' as const,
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
  spanName: 'role.warehouse-architect',
} as const;
