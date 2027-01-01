/**
 * SelfImpulse Enterprise Agent Platform — Connector: Couchbase
 *
 * Baseline RBAC/ABAC policy pack for the Couchbase connector.
 *
 * Category: Data & Streaming
 * High-performance document and mobile sync data.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Couchbase. */
export const COUCHBASE_ROLES = ['couchbase-viewer', 'couchbase-operator', 'couchbase-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildCouchbasePolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'couchbase.bucket.viewer.read',
      description: 'Viewers may read Bucket records',
      effect: 'allow-with-obligations',
      tools: ['couchbase.bucket.*'],
      actions: ['read'],
      roles: ['couchbase-viewer', 'couchbase-operator', 'couchbase-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'couchbase.scope.viewer.read',
      description: 'Viewers may read Scope records',
      effect: 'allow-with-obligations',
      tools: ['couchbase.scope.*'],
      actions: ['read'],
      roles: ['couchbase-viewer', 'couchbase-operator', 'couchbase-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'couchbase.write.approval',
      description: 'Any write into Couchbase requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['couchbase.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['couchbase-operator', 'couchbase-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'couchbase.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['couchbase.*'],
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
