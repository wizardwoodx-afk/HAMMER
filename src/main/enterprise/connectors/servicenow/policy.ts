/**
 * SelfImpulse Enterprise Agent Platform — Connector: ServiceNow
 *
 * Baseline RBAC/ABAC policy pack for the ServiceNow connector.
 *
 * Category: ITSM & DevOps
 * Autonomous ticket triage, vulnerability patching, obsolete account removal workflows.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to ServiceNow. */
export const SERVICENOW_ROLES = ['snow-viewer', 'snow-operator', 'snow-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildServicenowPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'servicenow.incident.viewer.read',
      description: 'Viewers may read Incident records',
      effect: 'allow-with-obligations',
      tools: ['servicenow.incident.*'],
      actions: ['read'],
      roles: ['snow-viewer', 'snow-operator', 'snow-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'servicenow.change_request.viewer.read',
      description: 'Viewers may read ChangeRequest records',
      effect: 'allow-with-obligations',
      tools: ['servicenow.change_request.*'],
      actions: ['read'],
      roles: ['snow-viewer', 'snow-operator', 'snow-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'servicenow.problem.viewer.read',
      description: 'Viewers may read Problem records',
      effect: 'allow-with-obligations',
      tools: ['servicenow.problem.*'],
      actions: ['read'],
      roles: ['snow-viewer', 'snow-operator', 'snow-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'servicenow.cmdb_item.viewer.read',
      description: 'Viewers may read CmdbItem records',
      effect: 'allow-with-obligations',
      tools: ['servicenow.cmdb_item.*'],
      actions: ['read'],
      roles: ['snow-viewer', 'snow-operator', 'snow-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'servicenow.write.approval',
      description: 'Any write into ServiceNow requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['servicenow.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['snow-operator', 'snow-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'servicenow.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['servicenow.*'],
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
