/**
 * SelfImpulse Enterprise Agent Platform
 * src/agents/templates/knowledge-curator.ts
 *
 * Spawn template for the "Knowledge Curator" role (Ops).
 * Mission: Keep knowledge bases fresh: deprecate stale docs, promote verified ones.
 *
 * Autonomy ceiling: L3-supervised-autonomy | Risk ceiling: low | Reports to: coo
 * Generated from the role catalog; the spawner instantiates these into
 * per-delegation four-tuples with masked, authorized context.
 */

import type { FourTuple } from '../../core/types.js';

/** Role id (matches ROLE_CATALOG). */
export const ROLE_ID = 'knowledge-curator';

/** Cost center used for AI FinOps attribution. */
export const COST_CENTER = 'agents:ops';

/** Default tool scope patterns for this role. */
export const TOOL_SCOPES: readonly string[] = ['gdrive.*', 'sharepoint.*', 'gmail.*'];

/** Role-specific success criteria appended to every delegation. */
export const ROLE_SUCCESS_CRITERIA: readonly string[] = [
  'Supplier risk checks attached to every PO action',
  'Knowledge stale items flagged for curation',
];

/**
 * Build the instruction part of this role's four-tuple for a task.
 * The spawner fills context and tools from the governed catalogs.
 */
export function buildKnowledgeCuratorInstruction(objective: string): FourTuple['instruction'] {
  return {
    objective: `[Knowledge Curator] ${objective}`,
    successCriteria: [
      ...ROLE_SUCCESS_CRITERIA.map((description, index) => ({
        id: `knowledge-curator:role-criterion:${index}`,
        description,
        check: 'artifact-contains' as const,
        params: { field: 'summary', nonEmpty: true },
        requiresHumanConfirmation: false,
      })),
      {
        id: 'knowledge-curator:no-violations',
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
  spanName: 'role.knowledge-curator',
} as const;
