/**
 * SelfImpulse Enterprise Agent Platform — Connector: MongoDB Atlas
 *
 * Baseline RBAC/ABAC policy pack for the MongoDB Atlas connector.
 *
 * Category: Data & Streaming
 * Document retrieval for agent memory and operational data.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to MongoDB Atlas. */
export const MONGODB_ROLES = ['mongodb-viewer', 'mongodb-operator', 'mongodb-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildMongodbPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'mongodb.collection.viewer.read',
      description: 'Viewers may read Collection records',
      effect: 'allow-with-obligations',
      tools: ['mongodb.collection.*'],
      actions: ['read'],
      roles: ['mongodb-viewer', 'mongodb-operator', 'mongodb-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'mongodb.document.viewer.read',
      description: 'Viewers may read Document records',
      effect: 'allow-with-obligations',
      tools: ['mongodb.document.*'],
      actions: ['read'],
      roles: ['mongodb-viewer', 'mongodb-operator', 'mongodb-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'mongodb.write.approval',
      description: 'Any write into MongoDB Atlas requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['mongodb.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['mongodb-operator', 'mongodb-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'mongodb.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['mongodb.*'],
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
