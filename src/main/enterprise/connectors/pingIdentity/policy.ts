/**
 * SelfImpulse Enterprise Agent Platform — Connector: Ping Identity
 *
 * Baseline RBAC/ABAC policy pack for the Ping Identity connector.
 *
 * Category: Identity & NHI
 * Ping IAM: workforce SSO, NHI token policies.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Ping Identity. */
export const PINGIDENTITY_ROLES = ['ping-viewer', 'ping-operator', 'ping-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildPingIdentityPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'pingIdentity.ping_user.viewer.read',
      description: 'Viewers may read PingUser records',
      effect: 'allow-with-obligations',
      tools: ['pingIdentity.ping_user.*'],
      actions: ['read'],
      roles: ['ping-viewer', 'ping-operator', 'ping-admin'],
      allowedFields: null,
      dataClasses: ['pii'],
      obligations: ['log-every-call', 'mask-fields:email'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'pingIdentity.token_policy.viewer.read',
      description: 'Viewers may read TokenPolicy records',
      effect: 'allow-with-obligations',
      tools: ['pingIdentity.token_policy.*'],
      actions: ['read'],
      roles: ['ping-viewer', 'ping-operator', 'ping-admin'],
      allowedFields: null,
      dataClasses: ['confidential'],
      obligations: ['log-every-call', 'mask-fields:scopes'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'pingIdentity.write.approval',
      description: 'Any write into Ping Identity requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['pingIdentity.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['ping-operator', 'ping-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'pingIdentity.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['pingIdentity.*'],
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
