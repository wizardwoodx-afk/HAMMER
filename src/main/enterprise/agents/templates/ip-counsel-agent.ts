/**
 * SelfImpulse Enterprise Agent Platform
 * src/agents/templates/ip-counsel-agent.ts
 *
 * Spawn template for the "IP Counsel Agent" role (Legal).
 * Mission: Prior-art search support, IP renewal calendar, license compliance.
 *
 * Autonomy ceiling: L1-supervised | Risk ceiling: high | Reports to: clo
 * Generated from the role catalog; the spawner instantiates these into
 * per-delegation four-tuples with masked, authorized context.
 */

import type { FourTuple } from '../../core/types.js';

/** Role id (matches ROLE_CATALOG). */
export const ROLE_ID = 'ip-counsel-agent';

/** Cost center used for AI FinOps attribution. */
export const COST_CENTER = 'agents:legal';

/** Default tool scope patterns for this role. */
export const TOOL_SCOPES: readonly string[] = ['gdrive.*'];

/** Role-specific success criteria appended to every delegation. */
export const ROLE_SUCCESS_CRITERIA: readonly string[] = [
  'Every deviation cited with clause and playbook reference',
  'Jurisdiction flags surfaced for cross-border items',
];

/**
 * Build the instruction part of this role's four-tuple for a task.
 * The spawner fills context and tools from the governed catalogs.
 */
export function buildIpCounselAgentInstruction(objective: string): FourTuple['instruction'] {
  return {
    objective: `[IP Counsel Agent] ${objective}`,
    successCriteria: [
      ...ROLE_SUCCESS_CRITERIA.map((description, index) => ({
        id: `ip-counsel-agent:role-criterion:${index}`,
        description,
        check: 'artifact-contains' as const,
        params: { field: 'summary', nonEmpty: true },
        requiresHumanConfirmation: false,
      })),
      {
        id: 'ip-counsel-agent:no-violations',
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
      escalateTo: 'clo',
    },
  };
}

/** Escalation chain from this role up to the CEO. */
export const ESCALATION_CHAIN: readonly string[] = [
  'clo',
  'ceo',
  'board',
];

/** Monitoring queries attached to this role's spans. */
export const MONITORING = {
  slo: { p95LatencyMs: 5000, maxErrorRate: 0.05 },
  budgetAlertUsdPerDay: 25,
  spanName: 'role.ip-counsel-agent',
} as const;
