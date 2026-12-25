/**
 * SelfImpulse Enterprise Agent Platform
 * src/agents/templates/refund-agent.ts
 *
 * Spawn template for the "Refund Agent" role (Support).
 * Mission: Compute entitlement, draft refund, request human approval, execute.
 *
 * Autonomy ceiling: L1-supervised | Risk ceiling: high | Reports to: cs-agent
 * Generated from the role catalog; the spawner instantiates these into
 * per-delegation four-tuples with masked, authorized context.
 */

import type { FourTuple } from '../../core/types.js';

/** Role id (matches ROLE_CATALOG). */
export const ROLE_ID = 'refund-agent';

/** Cost center used for AI FinOps attribution. */
export const COST_CENTER = 'agents:support';

/** Default tool scope patterns for this role. */
export const TOOL_SCOPES: readonly string[] = ['quickbooks.*', 'salesforce.*'];

/** Role-specific success criteria appended to every delegation. */
export const ROLE_SUCCESS_CRITERIA: readonly string[] = [
  'Resolution within entitlement matrix or escalated',
  'Customer notified with disclosure-compliant text',
];

/**
 * Build the instruction part of this role's four-tuple for a task.
 * The spawner fills context and tools from the governed catalogs.
 */
export function buildRefundAgentInstruction(objective: string): FourTuple['instruction'] {
  return {
    objective: `[Refund Agent] ${objective}`,
    successCriteria: [
      ...ROLE_SUCCESS_CRITERIA.map((description, index) => ({
        id: `refund-agent:role-criterion:${index}`,
        description,
        check: 'artifact-contains' as const,
        params: { field: 'summary', nonEmpty: true },
        requiresHumanConfirmation: false,
      })),
      {
        id: 'refund-agent:no-violations',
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
      escalateTo: 'cs-agent',
    },
  };
}

/** Escalation chain from this role up to the CEO. */
export const ESCALATION_CHAIN: readonly string[] = [
  'cs-agent',

];

/** Monitoring queries attached to this role's spans. */
export const MONITORING = {
  slo: { p95LatencyMs: 5000, maxErrorRate: 0.05 },
  budgetAlertUsdPerDay: 25,
  spanName: 'role.refund-agent',
} as const;
