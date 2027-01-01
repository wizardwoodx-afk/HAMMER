/**
 * SelfImpulse Enterprise Agent Platform — Connector: Gmail
 *
 * Baseline RBAC/ABAC policy pack for the Gmail connector.
 *
 * Category: Collaboration
 * Email-based workflows: approvals, customer responses, digest summarization.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Gmail. */
export const GMAIL_ROLES = ['gmail-viewer', 'gmail-operator', 'gmail-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildGmailPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'gmail.message.viewer.read',
      description: 'Viewers may read Message records',
      effect: 'allow-with-obligations',
      tools: ['gmail.message.*'],
      actions: ['read'],
      roles: ['gmail-viewer', 'gmail-operator', 'gmail-admin'],
      allowedFields: null,
      dataClasses: ['pii'],
      obligations: ['log-every-call', 'mask-fields:from,to'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'gmail.draft.viewer.read',
      description: 'Viewers may read Draft records',
      effect: 'allow-with-obligations',
      tools: ['gmail.draft.*'],
      actions: ['read'],
      roles: ['gmail-viewer', 'gmail-operator', 'gmail-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'gmail.write.approval',
      description: 'Any write into Gmail requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['gmail.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['gmail-operator', 'gmail-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'gmail.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['gmail.*'],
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
