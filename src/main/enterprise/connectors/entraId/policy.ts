/**
 * SelfImpulse Enterprise Agent Platform — Connector: Microsoft Entra ID
 *
 * Baseline RBAC/ABAC policy pack for the Microsoft Entra ID connector.
 *
 * Category: Identity & NHI
 * Entra ID agent identity governance: service principals, access reviews, conditional access.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Microsoft Entra ID. */
export const ENTRAID_ROLES = ['entra-viewer', 'entra-operator', 'entra-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildEntraIdPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'entraId.entra_user.viewer.read',
      description: 'Viewers may read EntraUser records',
      effect: 'allow-with-obligations',
      tools: ['entraId.entra_user.*'],
      actions: ['read'],
      roles: ['entra-viewer', 'entra-operator', 'entra-admin'],
      allowedFields: null,
      dataClasses: ['pii'],
      obligations: ['log-every-call', 'mask-fields:upn'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'entraId.service_principal.viewer.read',
      description: 'Viewers may read ServicePrincipal records',
      effect: 'allow-with-obligations',
      tools: ['entraId.service_principal.*'],
      actions: ['read'],
      roles: ['entra-viewer', 'entra-operator', 'entra-admin'],
      allowedFields: null,
      dataClasses: ['confidential'],
      obligations: ['log-every-call', 'mask-fields:permissions'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'entraId.access_review.viewer.read',
      description: 'Viewers may read AccessReview records',
      effect: 'allow-with-obligations',
      tools: ['entraId.access_review.*'],
      actions: ['read'],
      roles: ['entra-viewer', 'entra-operator', 'entra-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'entraId.write.approval',
      description: 'Any write into Microsoft Entra ID requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['entraId.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['entra-operator', 'entra-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'entraId.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['entraId.*'],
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
