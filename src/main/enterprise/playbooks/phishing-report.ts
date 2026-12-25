/**
 * SelfImpulse Enterprise Agent Platform
 * src/playbooks/phishing-report.ts
 *
 * Playbook: Phishing Email Triage. Analyze reported emails, detonate links safely, hunt for other recipients, revoke compromised tokens.
 */

/** Playbook metadata. */
export const PLAYBOOK_ID = 'phishing-report';
export const PLAYBOOK_TITLE = 'Phishing Email Triage';
export const PLAYBOOK_DESCRIPTION = "Analyze reported emails, detonate links safely, hunt for other recipients, revoke compromised tokens.";

/** The ordered playbook steps (deterministic spine, agentic detail). */
export interface PlaybookStep {
  stepId: string;
  action: string;
  control: 'deterministic' | 'agentic' | 'hybrid';
  requiresApproval: boolean;
}

export const PLAYBOOK_STEPS: readonly PlaybookStep[] = [
  { stepId: 'pb-1', action: "Fetch the reported message + headers from the mail connector (masked)", control: 'deterministic', requiresApproval: false },
  { stepId: 'pb-2', action: "Extract and sandbox-detonate URLs (microvm profile, no egress except gateway)", control: 'agentic', requiresApproval: false },
  { stepId: 'pb-3', action: "Search mail logs for other recipients of the same campaign", control: 'agentic', requiresApproval: false },
  { stepId: 'pb-4', action: "Reset credentials and revoke OBO tokens for users who clicked", control: 'hybrid', requiresApproval: false },
  { stepId: 'pb-5', action: "Open incident + user notification drafts for analyst approval", control: 'deterministic', requiresApproval: true },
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
