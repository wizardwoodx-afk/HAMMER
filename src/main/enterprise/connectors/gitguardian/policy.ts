/**
 * SelfImpulse Enterprise Agent Platform — Connector: GitGuardian
 *
 * Baseline RBAC/ABAC policy pack for the GitGuardian connector.
 *
 * Category: Identity & NHI
 * Secret exposure detection and rotation for machine identities.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to GitGuardian. */
export const GITGUARDIAN_ROLES = ['gitguardian-viewer', 'gitguardian-operator', 'gitguardian-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildGitguardianPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'gitguardian.secret_incident.viewer.read',
      description: 'Viewers may read SecretIncident records',
      effect: 'allow-with-obligations',
      tools: ['gitguardian.secret_incident.*'],
      actions: ['read'],
      roles: ['gitguardian-viewer', 'gitguardian-operator', 'gitguardian-admin'],
      allowedFields: null,
      dataClasses: ['credentials'],
      obligations: ['log-every-call', 'mask-fields:secretKind'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'gitguardian.monitored_repo.viewer.read',
      description: 'Viewers may read MonitoredRepo records',
      effect: 'allow-with-obligations',
      tools: ['gitguardian.monitored_repo.*'],
      actions: ['read'],
      roles: ['gitguardian-viewer', 'gitguardian-operator', 'gitguardian-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'gitguardian.write.approval',
      description: 'Any write into GitGuardian requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['gitguardian.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['gitguardian-operator', 'gitguardian-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'gitguardian.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['gitguardian.*'],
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
