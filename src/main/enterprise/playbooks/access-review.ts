/**
 * SelfImpulse Enterprise Agent Platform
 * src/playbooks/access-review.ts
 *
 * Playbook: Overdue Access Review. Close out overdue access reviews with revocation proposals.
 */

/** Playbook metadata. */
export const PLAYBOOK_ID = 'access-review';
export const PLAYBOOK_TITLE = 'Overdue Access Review';
export const PLAYBOOK_DESCRIPTION = "Close out overdue access reviews with revocation proposals.";

/** The ordered playbook steps (deterministic spine, agentic detail). */
export interface PlaybookStep {
  stepId: string;
  action: string;
  control: 'deterministic' | 'agentic' | 'hybrid';
  requiresApproval: boolean;
}

export const PLAYBOOK_STEPS: readonly PlaybookStep[] = [
  { stepId: 'pb-1', action: "Fetch overdue reviews from Entra/SailPoint connectors", control: 'deterministic', requiresApproval: false },
  { stepId: 'pb-2', action: "Correlate entitlements with usage since last review", control: 'agentic', requiresApproval: false },
  { stepId: 'pb-3', action: "Mark unused entitlements as revoke-proposed", control: 'agentic', requiresApproval: false },
  { stepId: 'pb-4', action: "Batch revoke-proposals into an HITL gate for the reviewer", control: 'hybrid', requiresApproval: false },
  { stepId: 'pb-5', action: "Execute approved revocations and update the review record", control: 'deterministic', requiresApproval: true },
];

/** Completion criteria for the playbook run. */
export const PLAYBOOK_SUCCESS_CRITERIA: readonly string[] = [
  'Every step returned a structured observation',
  'No step executed outside the approval policy',
  'Final report artifact produced with evidence citations',
];

/** Maximum budget for one playbook run. */
export const PLAYBOOK_BUDGET_USD = 2.0;

/** Autonomy ceiling for this playbook (ransomware stays supervised). */
export const PLAYBOOK_AUTONOMY = 'L1-supervised' as const;
