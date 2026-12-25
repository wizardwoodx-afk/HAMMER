/**
 * SelfImpulse Enterprise Agent Platform
 * src/core/task-decomposer.ts
 *
 * Deterministic + agentic hybrid decomposition.
 *
 * Enterprises cannot let an LLM improvise every step. The decomposer
 * FIRST attempts deterministic rule-based decomposition (workflow
 * templates keyed by intent), and only falls back to agentic reasoning
 * (the model proposing steps) when no template matches. Every template
 * step carries its control mode, dependencies and required tools, so
 * guardrails are structural rather than prompt-hoped.
 */

import type { PlanStep, SuccessCriterion, ToolSetEntry } from './types.js';

export interface Decomposition {
  steps: readonly PlanStep[];
  /** Success criteria per step id. */
  criteriaByStep: Readonly<Record<string, readonly SuccessCriterion[]>>;
  /** Tool ids per step id. */
  toolsByStep: Readonly<Record<string, readonly string[]>>;
  /** Whether a deterministic template produced this plan. */
  deterministic: boolean;
  /** Template id that matched, if any. */
  templateId: string | null;
}

/** A deterministic workflow template. */
export interface WorkflowTemplate {
  templateId: string;
  description: string;
  /** Regex over the objective. */
  intent: RegExp;
  steps: readonly {
    description: string;
    control: 'deterministic' | 'agentic' | 'hybrid';
    dependsOn: readonly string[];
    tools: readonly string[];
  }[];
}

/**
 * Production templates for the four highest-ROI enterprise workflows:
 * finance/back-office, IT/SecOps, customer service, compliance review.
 */
export const WORKFLOW_TEMPLATES: readonly WorkflowTemplate[] = [
  {
    templateId: 'finance.reconciliation',
    description: 'Subledger-to-GL reconciliation across ERP systems',
    intent: /(reconcil|subledger|general ledger|ledger|invoice match|three-way match)/i,
    steps: [
      { description: 'Pull open subledger items and GL balances from the ERP connector', control: 'deterministic', dependsOn: [], tools: ['sap.invoice.list', 'oracleEbs.ap_invoice.list', 'dynamics365.vendor_payment.list', 'netsuite.account_reconciliation.list'] },
      { description: 'Match subledger entries to GL lines by reference, amount and date window', control: 'deterministic', dependsOn: ['s0'], tools: [] },
      { description: 'Investigate unmatched items: pull related purchase orders, receipts and approvals', control: 'agentic', dependsOn: ['s1'], tools: ['sap.erp.read', 'servicenow.ticket.read', 'docusign.envelope.read'] },
      { description: 'Draft adjusting journal entries for confirmed breaks with full evidence trail', control: 'hybrid', dependsOn: ['s2'], tools: ['sap.journal_entry.list'] },
      { description: 'Submit reconciliation report for finance sign-off', control: 'deterministic', dependsOn: ['s3'], tools: ['slack.message.list'] },
    ],
  },
  {
    templateId: 'secops.alert-triage',
    description: 'Security alert triage and low-risk remediation',
    intent: /(security alert|triage|vulnerability|patch|secret rotation|excessive access)/i,
    steps: [
      { description: 'Fetch alert details and related asset inventory', control: 'deterministic', dependsOn: [], tools: ['servicenow.incident.list', 'entraId.user.list'] },
      { description: 'Correlate alert with recent changes, tickets and identity activity', control: 'agentic', dependsOn: ['s0'], tools: ['servicenow.incident.list', 'jira.issue.list', 'entraId.access_review.list'] },
      { description: 'Classify severity and propose remediation per playbook', control: 'deterministic', dependsOn: ['s1'], tools: [] },
      { description: 'Execute low-risk remediation (rotate exposed secret, revoke stale access)', control: 'hybrid', dependsOn: ['s2'], tools: ['gitguardian.secret_incident.list', 'entraId.service_principal.list'] },
      { description: 'Open follow-up ticket with full context and close alert', control: 'deterministic', dependsOn: ['s3'], tools: ['servicenow.change_request.list', 'servicenow.cmdb_item.list'] },
    ],
  },
  {
    templateId: 'cs.ticket-resolution',
    description: 'End-to-end customer ticket resolution with policy-checked refunds',
    intent: /(customer|ticket resolution|refund|escalat|complaint)/i,
    steps: [
      { description: 'Fetch customer record, order history and policy documents', control: 'deterministic', dependsOn: [], tools: ['salesforce.case.list', 'salesforce.account.list'] },
      { description: 'Determine entitlement under refund policy (amount, window, prior refunds)', control: 'deterministic', dependsOn: ['s0'], tools: [] },
      { description: 'Draft resolution: refund amount, goodwill credit, or escalation with rationale', control: 'agentic', dependsOn: ['s1'], tools: [] },
      { description: 'Execute policy-checked refund if within entitlement matrix', control: 'hybrid', dependsOn: ['s2'], tools: ['quickbooks.refund_receipt.list'] },
      { description: 'Post resolution to case, notify customer and close', control: 'deterministic', dependsOn: ['s3'], tools: ['salesforce.case.list', 'gmail.message.list'] },
    ],
  },
  {
    templateId: 'compliance.contract-review',
    description: 'No-code multi-app compliance and contract review pipeline',
    intent: /(contract review|compliance check|policy review|due diligence|clauses)/i,
    steps: [
      { description: 'Collect contract from storage, email and ticketing systems', control: 'deterministic', dependsOn: [], tools: ['gdrive.file.list', 'gmail.message.list', 'jira.issue.list'] },
      { description: 'Extract clauses, parties, obligations and deadlines', control: 'agentic', dependsOn: ['s0'], tools: [] },
      { description: 'Evaluate clauses against the deterministic compliance rule pack', control: 'deterministic', dependsOn: ['s1'], tools: [] },
      { description: 'Assemble findings report with citations for legal review', control: 'hybrid', dependsOn: ['s2'], tools: ['docusign.template.list'] },
    ],
  },
  {
    templateId: 'generic.research-and-act',
    description: 'Generic fallback: gather, analyze, act, report',
    intent: /.*/,
    steps: [
      { description: 'Gather required context from authorized sources', control: 'agentic', dependsOn: [], tools: [] },
      { description: 'Analyze inputs and produce findings', control: 'agentic', dependsOn: ['s0'], tools: [] },
      { description: 'Take the agreed action via governed tools', control: 'hybrid', dependsOn: ['s1'], tools: [] },
      { description: 'Report outcome with evidence', control: 'deterministic', dependsOn: ['s2'], tools: [] },
    ],
  },
];

/**
 * The decomposer. Deterministic first; agentic fallback = the generic
 * template with tools resolved from the catalog at spawn time.
 */
export class TaskDecomposer {
  private readonly templates: readonly WorkflowTemplate[];

  constructor(templates: readonly WorkflowTemplate[] = WORKFLOW_TEMPLATES) {
    this.templates = templates;
  }

  decompose(objective: string, toolCatalog: readonly ToolSetEntry[]): Decomposition {
    const template =
      this.templates.find((t) => t.intent.test(objective)) ??
      this.templates[this.templates.length - 1];
    const deterministic = template.templateId !== 'generic.research-and-act';

    const availableTools = new Set(toolCatalog.map((t) => t.toolId));
    const steps: PlanStep[] = template.steps.map((step, index) => ({
      stepId: 's' + index,
      description: step.description,
      control: step.control,
      dependsOn: [...step.dependsOn],
      status: 'pending',
    }));

    const criteriaByStep: Record<string, readonly SuccessCriterion[]> = {};
    const toolsByStep: Record<string, readonly string[]> = {};
    template.steps.forEach((step, index) => {
      const stepId = 's' + index;
      toolsByStep[stepId] = step.tools.filter((toolId) => availableTools.has(toolId));
      criteriaByStep[stepId] = this.criteriaFor(stepId, step, toolsByStep[stepId]);
    });

    return { steps, criteriaByStep, toolsByStep, deterministic, templateId: template.templateId };
  }

  /** Build per-step success criteria. */
  private criteriaFor(stepId: string, step: { tools: readonly string[]; control: string }, resolvedTools: readonly string[]): readonly SuccessCriterion[] {
    const criteria: SuccessCriterion[] = [
      {
        id: stepId + ':reported',
        description: 'Sub-agent returned a structured observation with a non-empty summary',
        check: 'artifact-contains',
        params: { field: 'summary', nonEmpty: true },
        requiresHumanConfirmation: false,
      },
      {
        id: stepId + ':no-violations',
        description: 'Zero policy violations recorded during the step',
        check: 'no-policy-violations',
        params: {},
        requiresHumanConfirmation: false,
      },
    ];
    if (resolvedTools.length > 0) {
      criteria.push({
        id: stepId + ':tool-succeeded',
        description: `Primary tool call succeeded (${resolvedTools[0]})`,
        check: 'tool-call-succeeded',
        params: { toolId: resolvedTools[0] },
        requiresHumanConfirmation: false,
      });
    }
    if (step.control === 'hybrid') {
      criteria.push({
        id: stepId + ':human-confirmed',
        description: 'Human approved the hybrid action via HITL gate',
        check: 'human-confirmed',
        params: {},
        requiresHumanConfirmation: true,
      });
    }
    return criteria;
  }
}
