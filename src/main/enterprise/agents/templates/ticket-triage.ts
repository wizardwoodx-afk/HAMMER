/**
 * SelfImpulse Enterprise Agent Platform
 * src/agents/templates/ticket-triage.ts
 *
 * Spawn template for the "Ticket Triage Agent" role (ITOps).
 * Mission: Classify, prioritize and route inbound tickets; kill duplicates.
 *
 * Autonomy ceiling: L4-full-autonomy | Risk ceiling: medium | Reports to: coo
 * Generated from the role catalog; the spawner instantiates these into
 * per-delegation four-tuples with masked, authorized context.
 */

import type { FourTuple } from '../../core/types.js';

/** Role id (matches ROLE_CATALOG). */
export const ROLE_ID = 'ticket-triage';

/** Cost center used for AI FinOps attribution. */
export const COST_CENTER = 'agents:itops';

/** Default tool scope patterns for this role. */
export const TOOL_SCOPES: readonly string[] = ['servicenow.*'];

/** Role-specific success criteria appended to every delegation. */
export const ROLE_SUCCESS_CRITERIA: readonly string[] = [
  'Ticket classified and routed without duplicate creation',
  'CI ownership updated for orphaned assets',
];

/**
 * Build the instruction part of this role's four-tuple for a task.
 * The spawner fills context and tools from the governed catalogs.
 */
export function buildTicketTriageInstruction(objective: string): FourTuple['instruction'] {
  return {
    objective: `[Ticket Triage Agent] ${objective}`,
    successCriteria: [
      ...ROLE_SUCCESS_CRITERIA.map((description, index) => ({
        id: `ticket-triage:role-criterion:${index}`,
        description,
        check: 'artifact-contains' as const,
        params: { field: 'summary', nonEmpty: true },
        requiresHumanConfirmation: false,
      })),
      {
        id: 'ticket-triage:no-violations',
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
  spanName: 'role.ticket-triage',
} as const;
