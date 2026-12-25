/**
 * SelfImpulse Enterprise Agent Platform — Connector: Confluent (Kafka)
 *
 * Baseline RBAC/ABAC policy pack for the Confluent (Kafka) connector.
 *
 * Category: Data & Streaming
 * Real-time event streams triggering multi-agent networks.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Confluent (Kafka). */
export const CONFLUENT_ROLES = ['confluent-viewer', 'confluent-operator', 'confluent-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildConfluentPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'confluent.topic.viewer.read',
      description: 'Viewers may read Topic records',
      effect: 'allow-with-obligations',
      tools: ['confluent.topic.*'],
      actions: ['read'],
      roles: ['confluent-viewer', 'confluent-operator', 'confluent-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'confluent.consumer_group.viewer.read',
      description: 'Viewers may read ConsumerGroup records',
      effect: 'allow-with-obligations',
      tools: ['confluent.consumer_group.*'],
      actions: ['read'],
      roles: ['confluent-viewer', 'confluent-operator', 'confluent-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'confluent.write.approval',
      description: 'Any write into Confluent (Kafka) requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['confluent.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['confluent-operator', 'confluent-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'confluent.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['confluent.*'],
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
