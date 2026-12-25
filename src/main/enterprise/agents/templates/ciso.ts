/**
 * SelfImpulse Enterprise Agent Platform
 * src/agents/templates/ciso.ts
 *
 * Spawn template for the "Chief Information Security Agent" role (Executive).
 * Mission: Own security posture: vulnerability SLAs, secret hygiene, agent access governance.
 *
 * Autonomy ceiling: L2-batched | Risk ceiling: critical | Reports to: ceo
 * Generated from the role catalog; the spawner instantiates these into
 * per-delegation four-tuples with masked, authorized context.
 */

import type { FourTuple } from '../../core/types.js';

/** Role id (matches ROLE_CATALOG). */
export const ROLE_ID = 'ciso';

/** Cost center used for AI FinOps attribution. */
export const COST_CENTER = 'agents:exec';

/** Default tool scope patterns for this role. */
export const TOOL_SCOPES: readonly string[] = ['entraId.*', 'okta.*', 'gitguardian.*', 'sailpoint.*', 'cyberarkIdira.*'];

/** Role-specific success criteria appended to every delegation. */
export const ROLE_SUCCESS_CRITERIA: readonly string[] = [
  'All delegated executives returned structured observations',
  'Board-ready summary composed within budget',
];

/**
 * Build the instruction part of this role's four-tuple for a task.
 * The spawner fills context and tools from the governed catalogs.
 */
export function buildCisoInstruction(objective: string): FourTuple['instruction'] {
  return {
    objective: `[Chief Information Security Agent] ${objective}`,
    successCriteria: [
      ...ROLE_SUCCESS_CRITERIA.map((description, index) => ({
        id: `ciso:role-criterion:${index}`,
        description,
        check: 'artifact-contains' as const,
        params: { field: 'summary', nonEmpty: true },
        requiresHumanConfirmation: false,
      })),
      {
        id: 'ciso:no-violations',
        description: 'Zero policy violations recorded',
        check: 'no-policy-violations' as const,
        params: {},
        requiresHumanConfirmation: false,
      },
    ],
    constraints: [
      { kind: 'max-tool-calls', limit: 15 },
      { kind: 'max-cost-usd', limit: 3.0 },
      { kind: 'deadline-ms', limit: 10 * 60 * 1000 },
      { kind: 'required-approval-tier', tier: 'high' as const },
    ],
    failurePolicy: {
      mode: 'escalate' as const,
      maxRetries: 2,
      backoffBaseMs: 500,
      compensatingActions: [],
      escalateTo: 'ceo',
    },
  };
}

/** Escalation chain from this role up to the CEO. */
export const ESCALATION_CHAIN: readonly string[] = [
  'ceo',
  'board',
];

/** Monitoring queries attached to this role's spans. */
export const MONITORING = {
  slo: { p95LatencyMs: 5000, maxErrorRate: 0.05 },
  budgetAlertUsdPerDay: 50,
  spanName: 'role.ciso',
} as const;
