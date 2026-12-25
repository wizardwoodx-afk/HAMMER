/**
 * SelfImpulse Enterprise Agent Platform — Connector: SailPoint
 *
 * Baseline RBAC/ABAC policy pack for the SailPoint connector.
 *
 * Category: Identity & NHI
 * Identity governance: certifications, entitlements, orphaned account detection.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to SailPoint. */
export const SAILPOINT_ROLES = ['sailpoint-viewer', 'sailpoint-operator', 'sailpoint-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildSailpointPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'sailpoint.identity.viewer.read',
      description: 'Viewers may read Identity records',
      effect: 'allow-with-obligations',
      tools: ['sailpoint.identity.*'],
      actions: ['read'],
      roles: ['sailpoint-viewer', 'sailpoint-operator', 'sailpoint-admin'],
      allowedFields: null,
      dataClasses: ['pii'],
      obligations: ['log-every-call', 'mask-fields:displayName,manager'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'sailpoint.certification.viewer.read',
      description: 'Viewers may read Certification records',
      effect: 'allow-with-obligations',
      tools: ['sailpoint.certification.*'],
      actions: ['read'],
      roles: ['sailpoint-viewer', 'sailpoint-operator', 'sailpoint-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'sailpoint.write.approval',
      description: 'Any write into SailPoint requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['sailpoint.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['sailpoint-operator', 'sailpoint-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'sailpoint.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['sailpoint.*'],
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
