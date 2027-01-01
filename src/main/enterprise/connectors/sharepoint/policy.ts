/**
 * SelfImpulse Enterprise Agent Platform — Connector: SharePoint
 *
 * Baseline RBAC/ABAC policy pack for the SharePoint connector.
 *
 * Category: Collaboration
 * Intranet content and list workflows: sites, lists, documents.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to SharePoint. */
export const SHAREPOINT_ROLES = ['sharepoint-viewer', 'sharepoint-operator', 'sharepoint-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildSharepointPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'sharepoint.site.viewer.read',
      description: 'Viewers may read Site records',
      effect: 'allow-with-obligations',
      tools: ['sharepoint.site.*'],
      actions: ['read'],
      roles: ['sharepoint-viewer', 'sharepoint-operator', 'sharepoint-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'sharepoint.list_item.viewer.read',
      description: 'Viewers may read ListItem records',
      effect: 'allow-with-obligations',
      tools: ['sharepoint.list_item.*'],
      actions: ['read'],
      roles: ['sharepoint-viewer', 'sharepoint-operator', 'sharepoint-admin'],
      allowedFields: null,
      dataClasses: ['pii'],
      obligations: ['log-every-call', 'mask-fields:assignedTo'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'sharepoint.write.approval',
      description: 'Any write into SharePoint requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['sharepoint.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['sharepoint-operator', 'sharepoint-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'sharepoint.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['sharepoint.*'],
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
