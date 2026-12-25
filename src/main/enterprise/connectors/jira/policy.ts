/**
 * SelfImpulse Enterprise Agent Platform — Connector: Jira
 *
 * Baseline RBAC/ABAC policy pack for the Jira connector.
 *
 * Category: ITSM & DevOps
 * Engineering work management: sprint analysis, vulnerability tickets, release tracking.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Jira. */
export const JIRA_ROLES = ['jira-viewer', 'jira-operator', 'jira-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildJiraPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'jira.issue.viewer.read',
      description: 'Viewers may read Issue records',
      effect: 'allow-with-obligations',
      tools: ['jira.issue.*'],
      actions: ['read'],
      roles: ['jira-viewer', 'jira-operator', 'jira-admin'],
      allowedFields: null,
      dataClasses: ['pii'],
      obligations: ['log-every-call', 'mask-fields:assignee'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'jira.sprint.viewer.read',
      description: 'Viewers may read Sprint records',
      effect: 'allow-with-obligations',
      tools: ['jira.sprint.*'],
      actions: ['read'],
      roles: ['jira-viewer', 'jira-operator', 'jira-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'jira.write.approval',
      description: 'Any write into Jira requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['jira.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['jira-operator', 'jira-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'jira.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['jira.*'],
      actions: ['export'],
      roles: ['dpo', 'compliance-officer'],
      allowedFields: null,
      dataClasses: ['pii', 'phi', 'financial', 'regulated-eu'],
      obligations: ['require-approval:critical', 'log-every-call'],
      priority: 300,
      enabled: true,
    },
  ];
}
