/**
 * SelfImpulse Enterprise Agent Platform — Connector: Okta (incl. Okta for AI Agents)
 *
 * Baseline RBAC/ABAC policy pack for the Okta (incl. Okta for AI Agents) connector.
 *
 * Category: Identity & NHI
 * Workforce and agent IAM: NHI governance, app assignments, device posture.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Okta (incl. Okta for AI Agents). */
export const OKTA_ROLES = ['okta-viewer', 'okta-operator', 'okta-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildOktaPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'okta.okta_user.viewer.read',
      description: 'Viewers may read OktaUser records',
      effect: 'allow-with-obligations',
      tools: ['okta.okta_user.*'],
      actions: ['read'],
      roles: ['okta-viewer', 'okta-operator', 'okta-admin'],
      allowedFields: null,
      dataClasses: ['pii'],
      obligations: ['log-every-call', 'mask-fields:login'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'okta.app_assignment.viewer.read',
      description: 'Viewers may read AppAssignment records',
      effect: 'allow-with-obligations',
      tools: ['okta.app_assignment.*'],
      actions: ['read'],
      roles: ['okta-viewer', 'okta-operator', 'okta-admin'],
      allowedFields: null,
      dataClasses: ['confidential'],
      obligations: ['log-every-call', 'mask-fields:scopes'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'okta.agent_identity.viewer.read',
      description: 'Viewers may read AgentIdentity records',
      effect: 'allow-with-obligations',
      tools: ['okta.agent_identity.*'],
      actions: ['read'],
      roles: ['okta-viewer', 'okta-operator', 'okta-admin'],
      allowedFields: null,
      dataClasses: ['pii', 'credentials', 'confidential'],
      obligations: ['log-every-call', 'mask-fields:ownerSubject,credentialType,scopes'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'okta.write.approval',
      description: 'Any write into Okta (incl. Okta for AI Agents) requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['okta.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['okta-operator', 'okta-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'okta.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['okta.*'],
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
