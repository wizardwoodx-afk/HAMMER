/**
 * SelfImpulse Enterprise Agent Platform — Connector: DocuSign
 *
 * Baseline RBAC/ABAC policy pack for the DocuSign connector.
 *
 * Category: HR & Legal
 * Automated contract and compliance review: envelopes, templates, signing status.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to DocuSign. */
export const DOCUSIGN_ROLES = ['docusign-viewer', 'docusign-operator', 'docusign-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildDocusignPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'docusign.envelope.viewer.read',
      description: 'Viewers may read Envelope records',
      effect: 'allow-with-obligations',
      tools: ['docusign.envelope.*'],
      actions: ['read'],
      roles: ['docusign-viewer', 'docusign-operator', 'docusign-admin'],
      allowedFields: null,
      dataClasses: ['pii'],
      obligations: ['log-every-call', 'mask-fields:signers'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'docusign.template.viewer.read',
      description: 'Viewers may read Template records',
      effect: 'allow-with-obligations',
      tools: ['docusign.template.*'],
      actions: ['read'],
      roles: ['docusign-viewer', 'docusign-operator', 'docusign-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'docusign.write.approval',
      description: 'Any write into DocuSign requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['docusign.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['docusign-operator', 'docusign-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'docusign.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['docusign.*'],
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
