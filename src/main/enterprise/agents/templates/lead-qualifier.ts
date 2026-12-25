/**
 * SelfImpulse Enterprise Agent Platform
 * src/agents/templates/lead-qualifier.ts
 *
 * Spawn template for the "Lead Qualifier" role (Revenue).
 * Mission: Score inbound leads; dedupe; route to owners with briefs.
 *
 * Autonomy ceiling: L4-full-autonomy | Risk ceiling: medium | Reports to: cmo
 * Generated from the role catalog; the spawner instantiates these into
 * per-delegation four-tuples with masked, authorized context.
 */

import type { FourTuple } from '../../core/types.js';

/** Role id (matches ROLE_CATALOG). */
export const ROLE_ID = 'lead-qualifier';

/** Cost center used for AI FinOps attribution. */
export const COST_CENTER = 'agents:revenue';

/** Default tool scope patterns for this role. */
export const TOOL_SCOPES: readonly string[] = ['salesforce.*'];

/** Role-specific success criteria appended to every delegation. */
export const ROLE_SUCCESS_CRITERIA: readonly string[] = [
  'Deal brief includes stakeholders, risks and next step',
  'Renewal ladder updated 90/60/30 days out',
];

/**
 * Build the instruction part of this role's four-tuple for a task.
 * The spawner fills context and tools from the governed catalogs.
 */
export function buildLeadQualifierInstruction(objective: string): FourTuple['instruction'] {
  return {
    objective: `[Lead Qualifier] ${objective}`,
    successCriteria: [
      ...ROLE_SUCCESS_CRITERIA.map((description, index) => ({
        id: `lead-qualifier:role-criterion:${index}`,
        description,
        check: 'artifact-contains' as const,
        params: { field: 'summary', nonEmpty: true },
        requiresHumanConfirmation: false,
      })),
      {
        id: 'lead-qualifier:no-violations',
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
      escalateTo: 'cmo',
    },
  };
}

/** Escalation chain from this role up to the CEO. */
export const ESCALATION_CHAIN: readonly string[] = [
  'cmo',
  'ceo',
  'board',
];

/** Monitoring queries attached to this role's spans. */
export const MONITORING = {
  slo: { p95LatencyMs: 5000, maxErrorRate: 0.05 },
  budgetAlertUsdPerDay: 25,
  spanName: 'role.lead-qualifier',
} as const;
