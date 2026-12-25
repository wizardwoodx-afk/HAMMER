/**
 * SelfImpulse Enterprise Agent Platform
 * src/playbooks/credential-leak.ts
 *
 * Playbook: Exposed Secret Response. Respond to GitGuardian-class secret exposure detections.
 */

/** Playbook metadata. */
export const PLAYBOOK_ID = 'credential-leak';
export const PLAYBOOK_TITLE = 'Exposed Secret Response';
export const PLAYBOOK_DESCRIPTION = "Respond to GitGuardian-class secret exposure detections.";

/** The ordered playbook steps (deterministic spine, agentic detail). */
export interface PlaybookStep {
  stepId: string;
  action: string;
  control: 'deterministic' | 'agentic' | 'hybrid';
  requiresApproval: boolean;
}

export const PLAYBOOK_STEPS: readonly PlaybookStep[] = [
  { stepId: 'pb-1', action: "Fetch the secret incident details (kind, validity, location)", control: 'deterministic', requiresApproval: false },
  { stepId: 'pb-2', action: "If VALID: rotate via CyberArk JIT immediately (compensating action pre-planned)", control: 'agentic', requiresApproval: false },
  { stepId: 'pb-3', action: "Audit access logs since first-seen timestamp for misuse", control: 'agentic', requiresApproval: false },
  { stepId: 'pb-4', action: "Open follow-up tickets for any misuse found", control: 'hybrid', requiresApproval: false },
  { stepId: 'pb-5', action: "Verify rotation completed and incident can be closed", control: 'deterministic', requiresApproval: false },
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
export const PLAYBOOK_AUTONOMY = 'L2-batched' as const;
