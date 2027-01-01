/**
 * SelfImpulse Enterprise Agent Platform
 * src/agents/templates/iam-auditor.ts
 *
 * Spawn template for the "IAM Audit Agent" role (Security).
 * Mission: Access reviews at scale; detect standing privileges and orphans.
 *
 * Autonomy ceiling: L2-batched | Risk ceiling: high | Reports to: ciso
 * Generated from the role catalog; the spawner instantiates these into
 * per-delegation four-tuples with masked, authorized context.
 */

import type { FourTuple } from '../../core/types.js';

/** Role id (matches ROLE_CATALOG). */
export const ROLE_ID = 'iam-auditor';

/** Cost center used for AI FinOps attribution. */
export const COST_CENTER = 'agents:security';

/** Default tool scope patterns for this role. */
export const TOOL_SCOPES: readonly string[] = ['okta.*', 'entraId.*', 'sailpoint.*'];

/** Role-specific success criteria appended to every delegation. */
export const ROLE_SUCCESS_CRITERIA: readonly string[] = [
  'Every alert classified with severity and playbook reference',
  'Remediations executed only within entitlement matrix',
  'Full audit trail present for each action',
];

/**
 * Build the instruction part of this role's four-tuple for a task.
 * The spawner fills context and tools from the governed catalogs.
 */
export function buildIamAuditorInstruction(objective: string): FourTuple['instruction'] {
  return {
    objective: `[IAM Audit Agent] ${objective}`,
    successCriteria: [
      ...ROLE_SUCCESS_CRITERIA.map((description, index) => ({
        id: `iam-auditor:role-criterion:${index}`,
        description,
        check: 'artifact-contains' as const,
        params: { field: 'summary', nonEmpty: true },
        requiresHumanConfirmation: false,
      })),
      {
        id: 'iam-auditor:no-violations',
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
      escalateTo: 'ciso',
    },
  };
}

/** Escalation chain from this role up to the CEO. */
export const ESCALATION_CHAIN: readonly string[] = [
  'ciso',
  'ceo',
  'board',
];

/** Monitoring queries attached to this role's spans. */
export const MONITORING = {
  slo: { p95LatencyMs: 2000, maxErrorRate: 0.05 },
  budgetAlertUsdPerDay: 25,
  spanName: 'role.iam-auditor',
} as const;
