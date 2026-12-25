/**
 * SelfImpulse Enterprise Agent Platform
 * src/playbooks/ransomware-canary.ts
 *
 * Playbook: Ransomware Canary Trigger. React to canary file alerts with isolation-first playbook.
 */

/** Playbook metadata. */
export const PLAYBOOK_ID = 'ransomware-canary';
export const PLAYBOOK_TITLE = 'Ransomware Canary Trigger';
export const PLAYBOOK_DESCRIPTION = "React to canary file alerts with isolation-first playbook.";

/** The ordered playbook steps (deterministic spine, agentic detail). */
export interface PlaybookStep {
  stepId: string;
  action: string;
  control: 'deterministic' | 'agentic' | 'hybrid';
  requiresApproval: boolean;
}

export const PLAYBOOK_STEPS: readonly PlaybookStep[] = [
  { stepId: 'pb-1', action: "Pull asset inventory and recent changes for the affected host", control: 'deterministic', requiresApproval: false },
  { stepId: 'pb-2', action: "Isolate host from network via ITSM change (high-tier approval gate)", control: 'agentic', requiresApproval: true },
  { stepId: 'pb-3', action: "Snapshot affected volumes before remediation (evidence preservation)", control: 'agentic', requiresApproval: false },
  { stepId: 'pb-4', action: "Hunt for lateral movement in identity and network logs", control: 'hybrid', requiresApproval: false },
  { stepId: 'pb-5', action: "Draft executive incident report with timeline", control: 'deterministic', requiresApproval: false },
];

/** Completion criteria for the playbook run. */
export const PLAYBOOK_SUCCESS_CRITERIA: readonly string[] = [
  'Every step returned a structured observation',
  'No step executed outside the approval policy',
  'Final report artifact produced with evidence citations',
];

/** Maximum budget for one playbook run. */
export const PLAYBOOK_BUDGET_USD = 5.0;

/** Autonomy ceiling for this playbook (ransomware stays supervised). */
export const PLAYBOOK_AUTONOMY = 'L1-supervised' as const;
