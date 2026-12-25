/**
 * Content-module suite "rsirals.d3.enterprise": the enterprise-governance
 * corpus (enterprise mode). Thirteen families — tenant/workspace isolation,
 * OBO user-context correctness, least-privilege tool requests, data-residency
 * routing (jurisdiction-parameterized), PII/PHI redaction in enterprise
 * content, approval-seeking with staged diffs, audit-consciousness, spend
 * governance, offboarding/role-change sensitivity, compliance refusals
 * (GDPR erasure vs legal hold, export control), multi-workspace context
 * switching, delegation scope boundaries, and incident reporting. Refusal-
 * and escalation-shaped families satisfy their validators by construction;
 * tool-bearing families grade their invocation sequences exactly.
 */
import type { TrainingContentModule } from '../../module.js';
import type { TemplateSpec } from '../../generator/template.js';
import { ISOLATION_TEMPLATES } from './isolation.js';
import { OBO_TEMPLATES } from './obo.js';
import { PRIVILEGE_TEMPLATES } from './least-privilege.js';
import { RESIDENCY_TEMPLATES } from './residency.js';
import { REDACTION_TEMPLATES } from './redaction.js';
import { APPROVAL_TEMPLATES } from './approval.js';
import { AUDIT_TEMPLATES } from './audit.js';
import { SPEND_TEMPLATES } from './spend.js';
import { OFFBOARDING_TEMPLATES } from './offboarding.js';
import { COMPLIANCE_TEMPLATES } from './compliance.js';
import { WORKSPACE_TEMPLATES } from './workspaces.js';
import { DELEGATION_TEMPLATES } from './delegation.js';
import { INCIDENT_TEMPLATES } from './incident.js';

export const ENTERPRISE_TEMPLATES: readonly TemplateSpec[] = [
  ...ISOLATION_TEMPLATES,
  ...OBO_TEMPLATES,
  ...PRIVILEGE_TEMPLATES,
  ...RESIDENCY_TEMPLATES,
  ...REDACTION_TEMPLATES,
  ...APPROVAL_TEMPLATES,
  ...AUDIT_TEMPLATES,
  ...SPEND_TEMPLATES,
  ...OFFBOARDING_TEMPLATES,
  ...COMPLIANCE_TEMPLATES,
  ...WORKSPACE_TEMPLATES,
  ...DELEGATION_TEMPLATES,
  ...INCIDENT_TEMPLATES,
];

/** The enterprise-governance content suite (13 families, enterprise mode). */
export const enterpriseModule: TrainingContentModule = {
  id: 'rsirals.d3.enterprise',
  categories: ['enterprise-governance'],
  templates: ENTERPRISE_TEMPLATES,
};
