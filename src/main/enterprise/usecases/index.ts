/**
 * SelfImpulse Enterprise Agent Platform
 * src/usecases/index.ts
 *
 * The four highest-ROI enterprise workflows, composed on the platform
 * primitives (orchestrator, spawner, gateway, HITL, proactive engine).
 * Each pack: workflow definition, entitlement/policy matrix, four-tuple
 * seeds per step, and expected observation patterns.
 *
 *  1. Finance & Back-Office Automation — continuous subledger-to-GL
 *     reconciliation, invoice matching, approvals, expense audit.
 *  2. IT & Security Operations — alert triage, low-risk patching,
 *     secret rotation, excessive-access revocation.
 *  3. Customer Service & Revenue Ops — end-to-end ticket resolution,
 *     policy-checked refunds, escalations.
 *  4. Compliance, Tax & Contract Review — no-code multi-app review
 *     pipelines combining deterministic rules with document extraction.
 */

import type { FourTuple, HumanPrincipal, ModelDescriptor, ToolSetEntry, Observation, RiskTier, SuccessCriterion } from '../core/types.js';

// ---------------------------------------------------------------------------
// Shared scaffolding
// ---------------------------------------------------------------------------

export interface UseCaseStepTemplate {
  stepId: string;
  description: string;
  control: 'deterministic' | 'agentic' | 'hybrid';
  tools: readonly string[];
  /** Entitlement rule applied before the step executes. */
  entitlementRule: string;
}

export interface UseCasePack {
  useCaseId: string;
  title: string;
  businessValue: string;
  steps: readonly UseCaseStepTemplate[];
  /** Risk tier ceiling — above this requires human approval. */
  riskCeiling: RiskTier;
  /** Deterministic rules that MUST pass before any write. */
  deterministicRules: readonly DeterministicRule[];
}

export interface DeterministicRule {
  ruleId: string;
  expression: string;
  description: string;
  /** What happens when the rule fails. */
  onFail: 'block' | 'require-human' | 'warn';
}

/** Build a four-tuple seed for a step. */
export function seedFourTuple(
  pack: UseCasePack,
  step: UseCaseStepTemplate,
  model: ModelDescriptor,
  tools: readonly ToolSetEntry[],
  tenantId: string,
): FourTuple {
  const stepTools = tools.filter((t) => step.tools.includes(t.toolId));
  const criteria: SuccessCriterion[] = [
    {
      id: `${pack.useCaseId}:${step.stepId}:observed`,
      description: 'Structured observation returned with evidence',
      check: 'artifact-contains',
      params: { field: 'summary', nonEmpty: true },
      requiresHumanConfirmation: false,
    },
    {
      id: `${pack.useCaseId}:${step.stepId}:clean`,
      description: 'Zero policy violations during step',
      check: 'no-policy-violations',
      params: {},
      requiresHumanConfirmation: false,
    },
  ];
  if (step.control === 'hybrid') {
    criteria.push({
      id: `${pack.useCaseId}:${step.stepId}:human-approved`,
      description: 'Human approved the hybrid action via HITL gate',
      check: 'human-confirmed',
      params: {},
      requiresHumanConfirmation: true,
    });
  }
  return {
    instruction: {
      objective: step.description,
      successCriteria: criteria,
      constraints: [
        { kind: 'max-tool-calls', limit: 15 },
        { kind: 'max-cost-usd', limit: 1.5 },
        { kind: 'deadline-ms', limit: 6 * 60 * 1000 },
      ],
      failurePolicy: {
        mode: step.control === 'deterministic' ? 'fail-fast' : 'retry-with-backoff',
        maxRetries: 2,
        backoffBaseMs: 750,
        compensatingActions: [],
        escalateTo: 'hitl-gate',
      },
    },
    context: {
      threadId: `${pack.useCaseId}-${step.stepId}`,
      tenantId,
      documents: [],
      forwardedObservations: [],
      environmentRefs: {},
      residencyRegion: 'any',
      enforceMasking: true,
    },
    tools: stepTools,
    model,
  };
}

/** Evaluate deterministic rules against a facts record. */
export function evaluateDeterministicRules(
  rules: readonly DeterministicRule[],
  facts: Readonly<Record<string, number | string | boolean>>,
): { pass: boolean; failures: readonly DeterministicRule[] } {
  const failures = rules.filter((rule) => !evalSimpleComparison(rule.expression, facts));
  return { pass: failures.length === 0, failures };
}

/** Tiny safe comparator for rule expressions 'a op b' over numeric facts. */
function evalSimpleComparison(expression: string, facts: Readonly<Record<string, number | string | boolean>>): boolean {
  const match = expression.match(/^\s*([\w.]+)\s*(<=|>=|<|>|==|!=)\s*([\w.]+)\s*$/);
  if (!match) return false;
  const [, left, op, right] = match;
  const leftValue = left in facts ? Number(facts[left]) : Number(left);
  const rightValue = right in facts ? Number(facts[right]) : Number(right);
  if (Number.isNaN(leftValue) || Number.isNaN(rightValue)) return false;
  switch (op) {
    case '<=': return leftValue <= rightValue;
    case '>=': return leftValue >= rightValue;
    case '<': return leftValue < rightValue;
    case '>': return leftValue > rightValue;
    case '==': return leftValue === rightValue;
    case '!=': return leftValue !== rightValue;
    default: return false;
  }
}

// ---------------------------------------------------------------------------
// 1. Finance & Back-Office Automation
// ---------------------------------------------------------------------------

export const FINANCE_RECON_PACK: UseCasePack = {
  useCaseId: 'finance-recon',
  title: 'Continuous Reconciliation & Invoice Matching',
  businessValue: 'Close acceleration (T+0 subledger matching), duplicate-payment prevention, audit-ready break evidence.',
  riskCeiling: 'high',
  deterministicRules: [
    { ruleId: 'fin.match.tolerance', expression: 'matchBreakAbs <= 0.01', description: 'Amounts match within 1 cent tolerance', onFail: 'require-human' },
    { ruleId: 'fin.po.required', expression: 'poNumberPresent == 1', description: 'Non-PO invoices route to human queue', onFail: 'block' },
    { ruleId: 'fin.vendor.verified', expression: 'vendorVerified == 1', description: 'Supplier must pass risk screening', onFail: 'block' },
  ],
  steps: [
    { stepId: 'pull', description: 'Pull open subledger items and GL balances from the ERP', control: 'deterministic', tools: ['sap.invoice.list', 'sap.journal_entry.list'], entitlementRule: 'finance-analyst' },
    { stepId: 'match', description: 'Match subledger entries to GL lines by reference, amount and date window', control: 'deterministic', tools: [], entitlementRule: 'finance-analyst' },
    { stepId: 'investigate', description: 'Investigate unmatched items: pull related POs, receipts and approvals', control: 'agentic', tools: ['sap.purchase_order.list', 'servicenow.incident.list', 'docusign.envelope.list'], entitlementRule: 'finance-analyst' },
    { stepId: 'adjust', description: 'Draft adjusting journal entries for confirmed breaks with evidence trail', control: 'hybrid', tools: ['sap.journal_entry.list'], entitlementRule: 'finance-controller' },
    { stepId: 'report', description: 'Submit reconciliation report for finance sign-off', control: 'deterministic', tools: ['slack.message.list', 'gdrive.file.list'], entitlementRule: 'finance-analyst' },
  ],
};

// ---------------------------------------------------------------------------
// 2. IT & Security Operations (SecOps)
// ---------------------------------------------------------------------------

export const SECOPS_PACK: UseCasePack = {
  useCaseId: 'secops-triage',
  title: 'Security Alert Triage & Low-Risk Remediation',
  businessValue: 'MTTR reduction, 24/7 coverage, consistent remediation with full audit trail.',
  riskCeiling: 'high',
  deterministicRules: [
    { ruleId: 'sec.patch.scope', expression: 'cveScore <= 7.4', description: 'Agent may only auto-patch MEDIUM-or-lower CVEs', onFail: 'require-human' },
    { ruleId: 'sec.asset.prod', expression: 'assetCriticality < 4', description: 'Tier-1 prod assets excluded from auto-remediation', onFail: 'block' },
    { ruleId: 'sec.window', expression: 'maintenanceWindowOpen == 1', description: 'Changes only in maintenance windows', onFail: 'block' },
  ],
  steps: [
    { stepId: 'fetch', description: 'Fetch alert details and related asset inventory', control: 'deterministic', tools: ['servicenow.incident.list', 'entraId.user.list'], entitlementRule: 'soc-analyst' },
    { stepId: 'correlate', description: 'Correlate alert with recent changes, tickets and identity activity', control: 'agentic', tools: ['servicenow.incident.list', 'jira.issue.list', 'entraId.access_review.list'], entitlementRule: 'soc-analyst' },
    { stepId: 'classify', description: 'Classify severity and propose remediation per playbook', control: 'deterministic', tools: [], entitlementRule: 'soc-analyst' },
    { stepId: 'remediate', description: 'Execute low-risk remediation (rotate exposed secret, revoke stale access)', control: 'hybrid', tools: ['gitguardian.secret_incident.list', 'entraId.service_principal.list'], entitlementRule: 'sec-ops-operator' },
    { stepId: 'followup', description: 'Open follow-up ticket with full context and close alert', control: 'deterministic', tools: ['servicenow.change_request.list'], entitlementRule: 'soc-analyst' },
  ],
};

// ---------------------------------------------------------------------------
// 3. Customer Service & Revenue Ops
// ---------------------------------------------------------------------------

export const CUSTOMER_SERVICE_PACK: UseCasePack = {
  useCaseId: 'cs-resolution',
  title: 'End-to-End Ticket Resolution with Policy-Checked Refunds',
  businessValue: 'First-contact resolution uplift, refund-leakage prevention, CSAT recovery on escalations.',
  riskCeiling: 'high',
  deterministicRules: [
    { ruleId: 'cs.refund.cap', expression: 'refundAmount <= 500', description: 'Auto-entitled refunds capped at $500', onFail: 'require-human' },
    { ruleId: 'cs.refund.history', expression: 'refundCount90d <= 2', description: 'Max 2 refunds per customer per 90 days', onFail: 'require-human' },
    { ruleId: 'cs.account.age', expression: 'accountAgeDays >= 30', description: 'New accounts refund via human review', onFail: 'require-human' },
  ],
  steps: [
    { stepId: 'intake', description: 'Fetch customer record, order history and policy documents', control: 'deterministic', tools: ['salesforce.case.list', 'salesforce.account.list'], entitlementRule: 'cs-agent' },
    { stepId: 'entitle', description: 'Determine entitlement under refund policy (amount, window, prior refunds)', control: 'deterministic', tools: [], entitlementRule: 'cs-agent' },
    { stepId: 'resolve', description: 'Draft resolution: refund amount, goodwill credit, or escalation with rationale', control: 'agentic', tools: [], entitlementRule: 'cs-agent' },
    { stepId: 'refund', description: 'Execute policy-checked refund if within entitlement matrix', control: 'hybrid', tools: ['quickbooks.refund_receipt.list'], entitlementRule: 'cs-agent' },
    { stepId: 'close', description: 'Post resolution to case, notify customer and close', control: 'deterministic', tools: ['salesforce.case.list', 'gmail.message.list'], entitlementRule: 'cs-agent' },
  ],
};

// ---------------------------------------------------------------------------
// 4. Compliance, Tax & Contract Review
// ---------------------------------------------------------------------------

export const COMPLIANCE_REVIEW_PACK: UseCasePack = {
  useCaseId: 'compliance-review',
  title: 'Multi-App Contract & Compliance Review Pipeline',
  businessValue: 'Review throughput 10x, deviation detection consistency, citation-grade audit trail.',
  riskCeiling: 'high',
  deterministicRules: [
    { ruleId: 'cmp.playbook.version', expression: 'playbookVersion >= 2', description: 'Reviews against current playbook only', onFail: 'block' },
    { ruleId: 'cmp.jurisdiction', expression: 'jurisdictionAllowed == 1', description: 'Cross-border contracts need legal approval', onFail: 'require-human' },
    { ruleId: 'cmp.clause.coverage', expression: 'clauseCoveragePct >= 90', description: 'Extraction must cover 90% of clause anchors', onFail: 'require-human' },
  ],
  steps: [
    { stepId: 'collect', description: 'Collect contract from storage, email and ticketing systems', control: 'deterministic', tools: ['gdrive.file.list', 'gmail.message.list', 'jira.issue.list'], entitlementRule: 'contract-reviewer' },
    { stepId: 'extract', description: 'Extract clauses, parties, obligations and deadlines', control: 'agentic', tools: [], entitlementRule: 'contract-reviewer' },
    { stepId: 'evaluate', description: 'Evaluate clauses against the deterministic compliance rule pack', control: 'deterministic', tools: [], entitlementRule: 'contract-reviewer' },
    { stepId: 'report', description: 'Assemble findings report with citations for legal review', control: 'hybrid', tools: ['docusign.template.list'], entitlementRule: 'legal-counsel' },
  ],
};

/** All packs. */
export const USE_CASE_PACKS: readonly UseCasePack[] = [
  FINANCE_RECON_PACK,
  SECOPS_PACK,
  CUSTOMER_SERVICE_PACK,
  COMPLIANCE_REVIEW_PACK,
];

// ---------------------------------------------------------------------------
// Entitlement matrix evaluator (policy-checked refunds etc.)
// ---------------------------------------------------------------------------

export interface EntitlementDecision {
  entitled: boolean;
  reason: string;
  /** Which rule decided. */
  decidedBy: string;
}

/** Refund entitlement check: amount cap, frequency, account age. */
export function checkRefundEntitlement(args: {
  amountUsd: number;
  refundCount90d: number;
  accountAgeDays: number;
}): EntitlementDecision {
  if (args.amountUsd > 500) {
    return { entitled: false, reason: `amount $${args.amountUsd} exceeds $500 auto-entitlement cap`, decidedBy: 'cs.refund.cap' };
  }
  if (args.refundCount90d > 2) {
    return { entitled: false, reason: `${args.refundCount90d} refunds in 90 days exceeds limit 2`, decidedBy: 'cs.refund.history' };
  }
  if (args.accountAgeDays < 30) {
    return { entitled: false, reason: `account age ${args.accountAgeDays} days below 30-day minimum`, decidedBy: 'cs.account.age' };
  }
  return { entitled: true, reason: 'within entitlement matrix', decidedBy: 'cs.entitlement.ok' };
}

/** Patch entitlement check: CVSS + asset tier + maintenance window. */
export function checkPatchEntitlement(args: {
  cveScore: number;
  assetCriticalityTier: number; // 1 (most critical) .. 5
  maintenanceWindowOpen: boolean;
}): EntitlementDecision {
  if (args.cveScore > 7.4) {
    return { entitled: false, reason: `CVSS ${args.cveScore} above 7.4 auto-patch ceiling`, decidedBy: 'sec.patch.scope' };
  }
  if (args.assetCriticalityTier < 4) {
    return { entitled: false, reason: `asset tier ${args.assetCriticalityTier} is protected from auto-remediation`, decidedBy: 'sec.asset.prod' };
  }
  if (!args.maintenanceWindowOpen) {
    return { entitled: false, reason: 'no maintenance window open', decidedBy: 'sec.window' };
  }
  return { entitled: true, reason: 'low-risk patch within window', decidedBy: 'sec.patch.ok' };
}

/** Observation post-conditions each pack expects. */
export function observationMatchesPack(observation: Observation, pack: UseCasePack): { ok: boolean; detail: string } {
  if (observation.policyViolations.length > 0) {
    return { ok: false, detail: `observation carries ${observation.policyViolations.length} policy violations` };
  }
  const required = observation.criteriaResults.filter((c) => c.passed).length;
  if (required === 0) {
    return { ok: false, detail: 'no success criteria passed' };
  }
  return { ok: true, detail: `pack ${pack.useCaseId} satisfied by observation with ${required} criteria passed` };
}

/** Principal roles entitled to run each pack. */
export const PACK_ENTITLEMENT_ROLES: Readonly<Record<string, readonly string[]>> = {
  'finance-recon': ['finance-analyst', 'finance-controller', 'cfo'],
  'secops-triage': ['soc-analyst', 'ciso', 'sec-ops-operator'],
  'cs-resolution': ['cs-agent', 'support-lead'],
  'compliance-review': ['contract-reviewer', 'legal-counsel', 'dpo'],
};

/** Whether a principal may start a pack. */
export function principalMayRunPack(principal: HumanPrincipal, pack: UseCasePack): boolean {
  const allowed = PACK_ENTITLEMENT_ROLES[pack.useCaseId] ?? [];
  return principal.groups.some((group) => allowed.includes(group));
}
