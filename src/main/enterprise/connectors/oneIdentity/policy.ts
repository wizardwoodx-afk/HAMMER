/**
 * SelfImpulse Enterprise Agent Platform — Connector: One Identity
 *
 * Baseline RBAC/ABAC policy pack for the One Identity connector.
 *
 * Category: Identity & NHI
 * IGA: access requests, birthright provisioning, recertification.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to One Identity. */
export const ONEIDENTITY_ROLES = ['oneidentity-viewer', 'oneidentity-operator', 'oneidentity-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildOneIdentityPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'oneIdentity.access_request.viewer.read',
      description: 'Viewers may read AccessRequest records',
      effect: 'allow-with-obligations',
      tools: ['oneIdentity.access_request.*'],
      actions: ['read'],
      roles: ['oneidentity-viewer', 'oneidentity-operator', 'oneidentity-admin'],
      allowedFields: null,
      dataClasses: ['pii', 'confidential'],
      obligations: ['log-every-call', 'mask-fields:requester,targetIdentity,entitlements'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'oneIdentity.birthright_role.viewer.read',
      description: 'Viewers may read BirthrightRole records',
      effect: 'allow-with-obligations',
      tools: ['oneIdentity.birthright_role.*'],
      actions: ['read'],
      roles: ['oneidentity-viewer', 'oneidentity-operator', 'oneidentity-admin'],
      allowedFields: null,
      dataClasses: ['confidential'],
      obligations: ['log-every-call', 'mask-fields:entitlements'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'oneIdentity.write.approval',
      description: 'Any write into One Identity requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['oneIdentity.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['oneidentity-operator', 'oneidentity-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'oneIdentity.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['oneIdentity.*'],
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
