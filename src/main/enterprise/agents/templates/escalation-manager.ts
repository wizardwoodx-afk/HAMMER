/**
 * SelfImpulse Enterprise Agent Platform
 * src/agents/templates/escalation-manager.ts
 *
 * Spawn template for the "Escalation Manager" role (Support).
 * Mission: Own red accounts: timeline, internal comms, save plans.
 *
 * Autonomy ceiling: L2-batched | Risk ceiling: high | Reports to: coo
 * Generated from the role catalog; the spawner instantiates these into
 * per-delegation four-tuples with masked, authorized context.
 */

import type { FourTuple } from '../../core/types.js';

/** Role id (matches ROLE_CATALOG). */
export const ROLE_ID = 'escalation-manager';

/** Cost center used for AI FinOps attribution. */
export const COST_CENTER = 'agents:support';

/** Default tool scope patterns for this role. */
export const TOOL_SCOPES: readonly string[] = ['salesforce.*', 'slack.*'];

/** Role-specific success criteria appended to every delegation. */
export const ROLE_SUCCESS_CRITERIA: readonly string[] = [
  'Resolution within entitlement matrix or escalated',
  'Customer notified with disclosure-compliant text',
];

/**
 * Build the instruction part of this role's four-tuple for a task.
 * The spawner fills context and tools from the governed catalogs.
 */
export function buildEscalationManagerInstruction(objective: string): FourTuple['instruction'] {
  return {
    objective: `[Escalation Manager] ${objective}`,
    successCriteria: [
      ...ROLE_SUCCESS_CRITERIA.map((description, index) => ({
        id: `escalation-manager:role-criterion:${index}`,
        description,
        check: 'artifact-contains' as const,
        params: { field: 'summary', nonEmpty: true },
        requiresHumanConfirmation: false,
      })),
      {
        id: 'escalation-manager:no-violations',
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
  spanName: 'role.escalation-manager',
} as const;
