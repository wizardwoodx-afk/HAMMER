/**
 * SelfImpulse Enterprise Agent Platform — Connector: Slack
 *
 * Baseline RBAC/ABAC policy pack for the Slack connector.
 *
 * Category: Collaboration
 * Human approvals (HITL), escalations and document-heavy workflows in channels.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Slack. */
export const SLACK_ROLES = ['slack-viewer', 'slack-operator', 'slack-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildSlackPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'slack.channel.viewer.read',
      description: 'Viewers may read Channel records',
      effect: 'allow-with-obligations',
      tools: ['slack.channel.*'],
      actions: ['read'],
      roles: ['slack-viewer', 'slack-operator', 'slack-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'slack.message.viewer.read',
      description: 'Viewers may read Message records',
      effect: 'allow-with-obligations',
      tools: ['slack.message.*'],
      actions: ['read'],
      roles: ['slack-viewer', 'slack-operator', 'slack-admin'],
      allowedFields: null,
      dataClasses: ['pii'],
      obligations: ['log-every-call', 'mask-fields:userId'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'slack.write.approval',
      description: 'Any write into Slack requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['slack.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['slack-operator', 'slack-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'slack.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['slack.*'],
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
