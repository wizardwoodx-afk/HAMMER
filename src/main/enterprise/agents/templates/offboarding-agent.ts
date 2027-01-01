/**
 * SelfImpulse Enterprise Agent Platform
 * src/agents/templates/offboarding-agent.ts
 *
 * Spawn template for the "Offboarding Agent" role (HR).
 * Mission: Zero-day leaver process: revoke access, archive, transfer assets.
 *
 * Autonomy ceiling: L2-batched | Risk ceiling: critical | Reports to: chro
 * Generated from the role catalog; the spawner instantiates these into
 * per-delegation four-tuples with masked, authorized context.
 */

import type { FourTuple } from '../../core/types.js';

/** Role id (matches ROLE_CATALOG). */
export const ROLE_ID = 'offboarding-agent';

/** Cost center used for AI FinOps attribution. */
export const COST_CENTER = 'agents:hr';

/** Default tool scope patterns for this role. */
export const TOOL_SCOPES: readonly string[] = ['workday.*', 'okta.*', 'entraId.*'];

/** Role-specific success criteria appended to every delegation. */
export const ROLE_SUCCESS_CRITERIA: readonly string[] = [
  'Day-one readiness checklist fully provisioned or escalated',
  'Leaver access revoked within zero-day SLA',
];

/**
 * Build the instruction part of this role's four-tuple for a task.
 * The spawner fills context and tools from the governed catalogs.
 */
export function buildOffboardingAgentInstruction(objective: string): FourTuple['instruction'] {
  return {
    objective: `[Offboarding Agent] ${objective}`,
    successCriteria: [
      ...ROLE_SUCCESS_CRITERIA.map((description, index) => ({
        id: `offboarding-agent:role-criterion:${index}`,
        description,
        check: 'artifact-contains' as const,
        params: { field: 'summary', nonEmpty: true },
        requiresHumanConfirmation: false,
      })),
      {
        id: 'offboarding-agent:no-violations',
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
      { kind: 'required-approval-tier', tier: 'high' as const },
    ],
    failurePolicy: {
      mode: 'escalate' as const,
      maxRetries: 2,
      backoffBaseMs: 500,
      compensatingActions: [],
      escalateTo: 'chro',
    },
  };
}

/** Escalation chain from this role up to the CEO. */
export const ESCALATION_CHAIN: readonly string[] = [
  'chro',
  'ceo',
  'board',
];

/** Monitoring queries attached to this role's spans. */
export const MONITORING = {
  slo: { p95LatencyMs: 5000, maxErrorRate: 0.05 },
  budgetAlertUsdPerDay: 25,
  spanName: 'role.offboarding-agent',
} as const;
