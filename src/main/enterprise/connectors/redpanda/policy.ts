/**
 * SelfImpulse Enterprise Agent Platform — Connector: Redpanda
 *
 * Baseline RBAC/ABAC policy pack for the Redpanda connector.
 *
 * Category: Data & Streaming
 * Low-latency Kafka-compatible streaming.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Redpanda. */
export const REDPANDA_ROLES = ['redpanda-viewer', 'redpanda-operator', 'redpanda-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildRedpandaPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'redpanda.redpanda_topic.viewer.read',
      description: 'Viewers may read RedpandaTopic records',
      effect: 'allow-with-obligations',
      tools: ['redpanda.redpanda_topic.*'],
      actions: ['read'],
      roles: ['redpanda-viewer', 'redpanda-operator', 'redpanda-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'redpanda.broker.viewer.read',
      description: 'Viewers may read Broker records',
      effect: 'allow-with-obligations',
      tools: ['redpanda.broker.*'],
      actions: ['read'],
      roles: ['redpanda-viewer', 'redpanda-operator', 'redpanda-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'redpanda.write.approval',
      description: 'Any write into Redpanda requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['redpanda.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['redpanda-operator', 'redpanda-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'redpanda.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['redpanda.*'],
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
