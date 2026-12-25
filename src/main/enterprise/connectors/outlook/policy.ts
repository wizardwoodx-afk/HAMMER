/**
 * SelfImpulse Enterprise Agent Platform — Connector: Microsoft Outlook
 *
 * Baseline RBAC/ABAC policy pack for the Microsoft Outlook connector.
 *
 * Category: Collaboration
 * Microsoft 365 mail and calendar workflows.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Microsoft Outlook. */
export const OUTLOOK_ROLES = ['outlook-viewer', 'outlook-operator', 'outlook-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildOutlookPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'outlook.mail.viewer.read',
      description: 'Viewers may read Mail records',
      effect: 'allow-with-obligations',
      tools: ['outlook.mail.*'],
      actions: ['read'],
      roles: ['outlook-viewer', 'outlook-operator', 'outlook-admin'],
      allowedFields: null,
      dataClasses: ['pii'],
      obligations: ['log-every-call', 'mask-fields:sender'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'outlook.event.viewer.read',
      description: 'Viewers may read Event records',
      effect: 'allow-with-obligations',
      tools: ['outlook.event.*'],
      actions: ['read'],
      roles: ['outlook-viewer', 'outlook-operator', 'outlook-admin'],
      allowedFields: null,
      dataClasses: ['pii'],
      obligations: ['log-every-call', 'mask-fields:attendees'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'outlook.write.approval',
      description: 'Any write into Microsoft Outlook requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['outlook.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['outlook-operator', 'outlook-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'outlook.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['outlook.*'],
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
