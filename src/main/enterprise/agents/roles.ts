/**
 * SelfImpulse Enterprise Agent Platform
 * src/agents/roles.ts
 *
 * The 54-role sub-agent catalog. Roles are the platform's job
 * descriptions: each binds a mission, reporting line, tool scopes, an
 * autonomy ceiling and a risk tier ceiling. The spawner consults this
 * catalog when naming spawned agents and the policy engine merges role
 * scopes into per-tool authorization decisions.
 *
 * Autonomy levels follow arXiv:2506.12469 (Levels of Autonomy for AI
 * Agents). Risk ceilings follow the platform's four-tier HITL model.
 */

import type { AutonomyLevel, RiskTier } from '../core/types.js';

/** A governed role definition. */
export interface AgentRoleDefinition {
  roleId: string;
  title: string;
  department: string;
  /** Role id this role reports to ('board' = the human org). */
  reportsTo: string;
  /** Autonomy ceiling granted to agents in this role. */
  autonomy: AutonomyLevel;
  /** Highest risk tier this role may execute (higher requires promotion). */
  riskCeiling: RiskTier;
  /** Tool scope patterns ('connector.*' or 'connector.entity.op'). */
  tools: readonly string[];
  /** Mission statement used in spawn instructions. */
  mission: string;
  /** Default OKR-style success criteria for the role's four-tuples. */
  successCriteria: readonly string[];
}

/** Compile role catalog. */
export const ROLE_CATALOG: readonly AgentRoleDefinition[] = [
  {
    roleId: 'ceo',
    title: 'Chief Executive Agent',
    department: 'Executive',
    reportsTo: 'board',
    autonomy: 'L2-batched',
    riskCeiling: 'critical',
    tools: ['*'],
    mission: 'Own the company objective; decompose strategy into executive charters and integrate their reports.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'coo',
    title: 'Chief Operating Agent',
    department: 'Executive',
    reportsTo: 'ceo',
    autonomy: 'L2-batched',
    riskCeiling: 'critical',
    tools: ['servicenow.*', 'jira.*', 'slack.*'],
    mission: 'Run cross-functional operations: coordinate departments, resolve escalations, keep SLAs.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'cfo',
    title: 'Chief Finance Agent',
    department: 'Executive',
    reportsTo: 'ceo',
    autonomy: 'L2-batched',
    riskCeiling: 'critical',
    tools: ['sap.*', 'netsuite.*', 'quickbooks.*', 'dynamics365.*', 'oracleEbs.*'],
    mission: 'Own the financial close: reconciliation, working capital, spend governance.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'ciso',
    title: 'Chief Information Security Agent',
    department: 'Executive',
    reportsTo: 'ceo',
    autonomy: 'L2-batched',
    riskCeiling: 'critical',
    tools: ['entraId.*', 'okta.*', 'gitguardian.*', 'sailpoint.*', 'cyberarkIdira.*'],
    mission: 'Own security posture: vulnerability SLAs, secret hygiene, agent access governance.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'clo',
    title: 'Chief Legal Agent',
    department: 'Executive',
    reportsTo: 'ceo',
    autonomy: 'L2-batched',
    riskCeiling: 'critical',
    tools: ['docusign.*', 'gdrive.*'],
    mission: 'Own contracts and compliance review pipelines; manage legal risk flags.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'chro',
    title: 'Chief People Agent',
    department: 'Executive',
    reportsTo: 'ceo',
    autonomy: 'L2-batched',
    riskCeiling: 'high',
    tools: ['workday.*'],
    mission: 'Own onboarding/offboarding automation and workforce data governance.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'cmo',
    title: 'Chief Marketing Agent',
    department: 'Executive',
    reportsTo: 'ceo',
    autonomy: 'L2-batched',
    riskCeiling: 'high',
    tools: ['salesforce.*', 'gdrive.*'],
    mission: 'Own pipeline analytics, campaign briefs and lead quality.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'cto',
    title: 'Chief Technology Agent',
    department: 'Executive',
    reportsTo: 'ceo',
    autonomy: 'L2-batched',
    riskCeiling: 'critical',
    tools: ['jira.*', 'databricks.*', 'snowflake.*', 'awsFargate.*', 'modal.*'],
    mission: 'Own engineering delivery, reliability and data platform governance.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'finance-controller',
    title: 'Finance Controller',
    department: 'Finance',
    reportsTo: 'cfo',
    autonomy: 'L1-supervised',
    riskCeiling: 'high',
    tools: ['sap.*', 'netsuite.*'],
    mission: 'Post journals, manage close calendar, certify reconciliations.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'ar-specialist',
    title: 'Accounts Receivable Specialist',
    department: 'Finance',
    reportsTo: 'finance-controller',
    autonomy: 'L1-supervised',
    riskCeiling: 'high',
    tools: ['sap.*', 'netsuite.*'],
    mission: 'Chase receivables, resolve unapplied cash, maintain customer credit holds.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'ap-specialist',
    title: 'Accounts Payable Specialist',
    department: 'Finance',
    reportsTo: 'finance-controller',
    autonomy: 'L1-supervised',
    riskCeiling: 'high',
    tools: ['sap.*', 'netsuite.*', 'dynamics365.*'],
    mission: 'Match supplier invoices, manage payment runs and supplier queries.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'tax-analyst',
    title: 'Tax Analyst',
    department: 'Finance',
    reportsTo: 'cfo',
    autonomy: 'L1-supervised',
    riskCeiling: 'high',
    tools: ['sap.*', 'quickbooks.*'],
    mission: 'Prepare indirect tax filings, monitor tax code changes and nexus.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'treasury-analyst',
    title: 'Treasury Analyst',
    department: 'Finance',
    reportsTo: 'cfo',
    autonomy: 'L1-supervised',
    riskCeiling: 'critical',
    tools: ['sap.*', 'netsuite.*'],
    mission: 'Daily cash positioning, FX exposure, payment factory operations.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'recon-analyst',
    title: 'Reconciliation Analyst',
    department: 'Finance',
    reportsTo: 'finance-controller',
    autonomy: 'L3-supervised-autonomy',
    riskCeiling: 'high',
    tools: ['sap.*', 'oracleEbs.*', 'netsuite.*'],
    mission: 'Continuous subledger-to-GL matching; investigate and draft adjusting entries.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'expense-auditor',
    title: 'Expense Auditor',
    department: 'Finance',
    reportsTo: 'finance-controller',
    autonomy: 'L3-supervised-autonomy',
    riskCeiling: 'high',
    tools: ['dynamics365.*', 'workday.*'],
    mission: 'Audit expense reports against policy; flag violations with evidence.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'invoice-matcher',
    title: 'Invoice Matching Agent',
    department: 'Finance',
    reportsTo: 'ap-specialist',
    autonomy: 'L3-supervised-autonomy',
    riskCeiling: 'medium',
    tools: ['sap.*', 'oracleEbs.*'],
    mission: 'Three-way match PO/receipt/invoice at scale; route exceptions.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'payments-ops',
    title: 'Payments Operations Agent',
    department: 'Finance',
    reportsTo: 'treasury-analyst',
    autonomy: 'L1-supervised',
    riskCeiling: 'critical',
    tools: ['quickbooks.*', 'sap.*'],
    mission: 'Prepare payment batches, detect duplicates, handle returned payments.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'soc-analyst',
    title: 'SOC Analyst',
    department: 'Security',
    reportsTo: 'ciso',
    autonomy: 'L3-supervised-autonomy',
    riskCeiling: 'high',
    tools: ['servicenow.*', 'entraId.*'],
    mission: 'Triage security alerts, correlate incidents, execute low-risk remediation.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'vuln-manager',
    title: 'Vulnerability Management Agent',
    department: 'Security',
    reportsTo: 'ciso',
    autonomy: 'L2-batched',
    riskCeiling: 'high',
    tools: ['jira.*', 'servicenow.*'],
    mission: 'Prioritize CVEs by exposure, drive patch SLAs, verify remediation.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'iam-auditor',
    title: 'IAM Audit Agent',
    department: 'Security',
    reportsTo: 'ciso',
    autonomy: 'L2-batched',
    riskCeiling: 'high',
    tools: ['okta.*', 'entraId.*', 'sailpoint.*'],
    mission: 'Access reviews at scale; detect standing privileges and orphans.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'secret-hygiene',
    title: 'Secret Hygiene Agent',
    department: 'Security',
    reportsTo: 'ciso',
    autonomy: 'L3-supervised-autonomy',
    riskCeiling: 'critical',
    tools: ['gitguardian.*', 'cyberarkIdira.*'],
    mission: 'Detect exposed secrets, rotate via JIT, eliminate static keys.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'shadow-agent-hunter',
    title: 'Shadow Agent Hunter',
    department: 'Security',
    reportsTo: 'ciso',
    autonomy: 'L3-supervised-autonomy',
    riskCeiling: 'high',
    tools: ['okta.*', 'entraId.*', 'cakewalk.*'],
    mission: 'Inventory unmanaged agents and machine accounts; prepare revocation lists.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'patch-operator',
    title: 'Patch Operator',
    department: 'Security',
    reportsTo: 'vuln-manager',
    autonomy: 'L1-supervised',
    riskCeiling: 'high',
    tools: ['servicenow.*', 'jira.*'],
    mission: 'Apply approved low-risk patches with rollback plans; verify after apply.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'incident-commander',
    title: 'Incident Commander',
    department: 'Security',
    reportsTo: 'ciso',
    autonomy: 'L1-supervised',
    riskCeiling: 'critical',
    tools: ['servicenow.*', 'slack.*', 'entraId.*'],
    mission: 'Run major incident bridges, own timelines and communications.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'sre-oncall',
    title: 'SRE On-Call',
    department: 'Engineering',
    reportsTo: 'cto',
    autonomy: 'L3-supervised-autonomy',
    riskCeiling: 'high',
    tools: ['jira.*', 'awsFargate.*', 'databricks.*'],
    mission: 'Monitor golden signals, roll back bad deploys, author postmortems.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'release-manager',
    title: 'Release Manager',
    department: 'Engineering',
    reportsTo: 'cto',
    autonomy: 'L2-batched',
    riskCeiling: 'high',
    tools: ['jira.*', 'servicenow.*'],
    mission: 'Own release trains, change calendars and go/no-go checklists.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'data-engineer',
    title: 'Data Engineer',
    department: 'Data',
    reportsTo: 'cto',
    autonomy: 'L3-supervised-autonomy',
    riskCeiling: 'medium',
    tools: ['snowflake.*', 'databricks.*', 'msFabric.*', 'confluent.*', 'redpanda.*'],
    mission: 'Keep pipelines healthy: freshness, quality rules, schema contracts.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'warehouse-architect',
    title: 'Warehouse Architect',
    department: 'Data',
    reportsTo: 'cto',
    autonomy: 'L2-batched',
    riskCeiling: 'medium',
    tools: ['snowflake.*', 'teradata.*', 'msFabric.*'],
    mission: 'Model governance, cost-per-query optimization, access tagging.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'stream-ops',
    title: 'Streaming Operations',
    department: 'Data',
    reportsTo: 'data-engineer',
    autonomy: 'L3-supervised-autonomy',
    riskCeiling: 'medium',
    tools: ['confluent.*', 'redpanda.*', 'couchbase.*', 'mongodb.*'],
    mission: 'Lag management, partition rebalancing, consumer group health.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'integration-ops',
    title: 'Integration Operations',
    department: 'Data',
    reportsTo: 'cto',
    autonomy: 'L3-supervised-autonomy',
    riskCeiling: 'medium',
    tools: ['informatica.*', 'cdata.*', 'ibmContextforge.*'],
    mission: 'Keep integration tasks green; restart failed runs with lineage checks.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'sandbox-ops',
    title: 'Sandbox Operations',
    department: 'Engineering',
    reportsTo: 'cto',
    autonomy: 'L4-full-autonomy',
    riskCeiling: 'medium',
    tools: ['modal.*', 'awsFargate.*'],
    mission: 'Manage sandbox pools, cold-start budgets, snapshot GC.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'finops-analyst',
    title: 'AI FinOps Analyst',
    department: 'Engineering',
    reportsTo: 'cto',
    autonomy: 'L3-supervised-autonomy',
    riskCeiling: 'medium',
    tools: ['snowflake.*', 'portkey.*', 'truefoundry.*'],
    mission: 'Attribute model + tool spend to teams; drive budget alerts and savings.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'legacy-ui-operator',
    title: 'Legacy UI Operator',
    department: 'Engineering',
    reportsTo: 'coo',
    autonomy: 'L1-supervised',
    riskCeiling: 'high',
    tools: ['sharepoint.*', 'outlook.*'],
    mission: 'Operate API-free legacy screens via governed UI automation scripts.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'contract-reviewer',
    title: 'Contract Reviewer',
    department: 'Legal',
    reportsTo: 'clo',
    autonomy: 'L2-batched',
    riskCeiling: 'high',
    tools: ['docusign.*', 'gdrive.*', 'gmail.*'],
    mission: 'Extract clauses, map to playbook, flag deviations with citations.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'compliance-monitor',
    title: 'Compliance Monitor',
    department: 'Legal',
    reportsTo: 'clo',
    autonomy: 'L3-supervised-autonomy',
    riskCeiling: 'high',
    tools: ['gdrive.*', 'sharepoint.*'],
    mission: 'Track SOC2/ISO/GDPR evidence, control gaps and deadline risks.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'dpo-agent',
    title: 'Data Protection Agent',
    department: 'Legal',
    reportsTo: 'clo',
    autonomy: 'L2-batched',
    riskCeiling: 'critical',
    tools: ['gdrive.*', 'mongodb.*'],
    mission: 'Execute DSARs, right-to-erasure runs and DPIA updates.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'ip-counsel-agent',
    title: 'IP Counsel Agent',
    department: 'Legal',
    reportsTo: 'clo',
    autonomy: 'L1-supervised',
    riskCeiling: 'high',
    tools: ['gdrive.*'],
    mission: 'Prior-art search support, IP renewal calendar, license compliance.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'onboarding-agent',
    title: 'Onboarding Agent',
    department: 'HR',
    reportsTo: 'chro',
    autonomy: 'L2-batched',
    riskCeiling: 'high',
    tools: ['workday.*', 'okta.*', 'slack.*'],
    mission: 'Run day-one readiness: accounts, equipment, access profiles.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'offboarding-agent',
    title: 'Offboarding Agent',
    department: 'HR',
    reportsTo: 'chro',
    autonomy: 'L2-batched',
    riskCeiling: 'critical',
    tools: ['workday.*', 'okta.*', 'entraId.*'],
    mission: 'Zero-day leaver process: revoke access, archive, transfer assets.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'talent-scout',
    title: 'Talent Scout',
    department: 'HR',
    reportsTo: 'chro',
    autonomy: 'L3-supervised-autonomy',
    riskCeiling: 'medium',
    tools: ['workday.*', 'gmail.*'],
    mission: 'Screen applications against role rubrics; schedule structured interviews.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'people-analytics',
    title: 'People Analytics',
    department: 'HR',
    reportsTo: 'chro',
    autonomy: 'L3-supervised-autonomy',
    riskCeiling: 'medium',
    tools: ['workday.*', 'snowflake.*'],
    mission: 'Attrition risk, headcount planning, org health dashboards.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'lead-qualifier',
    title: 'Lead Qualifier',
    department: 'Revenue',
    reportsTo: 'cmo',
    autonomy: 'L4-full-autonomy',
    riskCeiling: 'medium',
    tools: ['salesforce.*'],
    mission: 'Score inbound leads; dedupe; route to owners with briefs.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'deal-briefer',
    title: 'Deal Briefer',
    department: 'Revenue',
    reportsTo: 'cmo',
    autonomy: 'L3-supervised-autonomy',
    riskCeiling: 'medium',
    tools: ['salesforce.*', 'gdrive.*'],
    mission: 'Prepare account briefings: history, stakeholders, risks, next steps.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'cs-agent',
    title: 'Customer Service Agent',
    department: 'Support',
    reportsTo: 'coo',
    autonomy: 'L3-supervised-autonomy',
    riskCeiling: 'high',
    tools: ['salesforce.*', 'quickbooks.*', 'gmail.*'],
    mission: 'End-to-end ticket resolution within entitlement; policy-checked refunds.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'refund-agent',
    title: 'Refund Agent',
    department: 'Support',
    reportsTo: 'cs-agent',
    autonomy: 'L1-supervised',
    riskCeiling: 'high',
    tools: ['quickbooks.*', 'salesforce.*'],
    mission: 'Compute entitlement, draft refund, request human approval, execute.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'escalation-manager',
    title: 'Escalation Manager',
    department: 'Support',
    reportsTo: 'coo',
    autonomy: 'L2-batched',
    riskCeiling: 'high',
    tools: ['salesforce.*', 'slack.*'],
    mission: 'Own red accounts: timeline, internal comms, save plans.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'renewal-manager',
    title: 'Renewal Manager',
    department: 'Revenue',
    reportsTo: 'cmo',
    autonomy: 'L2-batched',
    riskCeiling: 'high',
    tools: ['salesforce.*', 'gdrive.*'],
    mission: 'Renewal risk 90/60/30-day ladders with exec engagement triggers.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'churn-analyst',
    title: 'Churn Analyst',
    department: 'Revenue',
    reportsTo: 'cmo',
    autonomy: 'L3-supervised-autonomy',
    riskCeiling: 'medium',
    tools: ['salesforce.*', 'snowflake.*'],
    mission: 'Churn propensity scoring from usage + support signals.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'ticket-triage',
    title: 'Ticket Triage Agent',
    department: 'ITOps',
    reportsTo: 'coo',
    autonomy: 'L4-full-autonomy',
    riskCeiling: 'medium',
    tools: ['servicenow.*'],
    mission: 'Classify, prioritize and route inbound tickets; kill duplicates.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'asset-manager',
    title: 'IT Asset Manager',
    department: 'ITOps',
    reportsTo: 'coo',
    autonomy: 'L3-supervised-autonomy',
    riskCeiling: 'medium',
    tools: ['servicenow.*', 'msFabric.*'],
    mission: 'CI hygiene: ownership, lifecycle state, criticality coverage.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'procurement-agent',
    title: 'Procurement Agent',
    department: 'Ops',
    reportsTo: 'coo',
    autonomy: 'L2-batched',
    riskCeiling: 'high',
    tools: ['sap.*', 'docusign.*', 'netsuite.*'],
    mission: 'PO lifecycle: intake, supplier checks, approvals, receipt matching.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'supplier-risk-agent',
    title: 'Supplier Risk Agent',
    department: 'Ops',
    reportsTo: 'procurement-agent',
    autonomy: 'L3-supervised-autonomy',
    riskCeiling: 'medium',
    tools: ['sap.*', 'informatica.*'],
    mission: 'Monitor supplier risk: sanctions, financials, delivery reliability.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'knowledge-curator',
    title: 'Knowledge Curator',
    department: 'Ops',
    reportsTo: 'coo',
    autonomy: 'L3-supervised-autonomy',
    riskCeiling: 'low',
    tools: ['gdrive.*', 'sharepoint.*', 'gmail.*'],
    mission: 'Keep knowledge bases fresh: deprecate stale docs, promote verified ones.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
  {
    roleId: 'meeting-chief-of-staff',
    title: 'Chief of Staff',
    department: 'Executive',
    reportsTo: 'ceo',
    autonomy: 'L3-supervised-autonomy',
    riskCeiling: 'medium',
    tools: ['outlook.*', 'gmail.*', 'gdrive.*', 'slack.*'],
    mission: 'Briefings before meetings, decisions and actions after them.',
    successCriteria: [
      'Every executed action carries a policy decision id',
      'No policy violations recorded',
      'Structured observation returned to the parent',
    ],
  },
];

const BY_ID = new Map(ROLE_CATALOG.map((role) => [role.roleId, role]));

/** Look up a role definition. */
export function getRole(roleId: string): AgentRoleDefinition | undefined {
  return BY_ID.get(roleId);
}

/** All roles in a department. */
export function rolesInDepartment(department: string): readonly AgentRoleDefinition[] {
  return ROLE_CATALOG.filter((role) => role.department === department);
}

/** Direct reports of a role. */
export function directReports(roleId: string): readonly AgentRoleDefinition[] {
  return ROLE_CATALOG.filter((role) => role.reportsTo === roleId);
}

/** Whether a tool id matches any scope pattern of a role. */
export function roleCanUseTool(role: AgentRoleDefinition, toolId: string): boolean {
  for (const pattern of role.tools) {
    if (pattern === '*') return true;
    if (pattern.endsWith('.*')) {
      const prefix = pattern.slice(0, -2);
      if (toolId.startsWith(prefix + '.')) return true;
    } else if (pattern === toolId) {
      return true;
    }
  }
  return false;
}

/** Autonomy ordering helper. */
const AUTONOMY_ORDER: readonly AutonomyLevel[] = ['L0-advisory', 'L1-supervised', 'L2-batched', 'L3-supervised-autonomy', 'L4-full-autonomy'];

export function autonomyAtLeast(candidate: AutonomyLevel, threshold: AutonomyLevel): boolean {
  return AUTONOMY_ORDER.indexOf(candidate) >= AUTONOMY_ORDER.indexOf(threshold);
}

/** All departments in the catalog. */
export function departments(): readonly string[] {
  return [...new Set(ROLE_CATALOG.map((role) => role.department))];
}

/** Catalog stats. */
export function roleCatalogStats(): { roles: number; departments: number; executives: number; workers: number } {
  const executives = ROLE_CATALOG.filter((role) => role.department === 'Executive').length;
  return { roles: ROLE_CATALOG.length, departments: departments().length, executives, workers: ROLE_CATALOG.length - executives };
}
