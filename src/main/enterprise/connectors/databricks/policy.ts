/**
 * SelfImpulse Enterprise Agent Platform — Connector: Databricks
 *
 * Baseline RBAC/ABAC policy pack for the Databricks connector.
 *
 * Category: Data & Streaming
 * Lakehouse jobs, clusters, Unity Catalog governance.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Databricks. */
export const DATABRICKS_ROLES = ['databricks-viewer', 'databricks-operator', 'databricks-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildDatabricksPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'databricks.job.viewer.read',
      description: 'Viewers may read Job records',
      effect: 'allow-with-obligations',
      tools: ['databricks.job.*'],
      actions: ['read'],
      roles: ['databricks-viewer', 'databricks-operator', 'databricks-admin'],
      allowedFields: null,
      dataClasses: ['pii', 'financial'],
      obligations: ['log-every-call', 'mask-fields:ownerEmail,costPerRunUsd'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'databricks.unity_catalog_grant.viewer.read',
      description: 'Viewers may read UnityCatalogGrant records',
      effect: 'allow-with-obligations',
      tools: ['databricks.unity_catalog_grant.*'],
      actions: ['read'],
      roles: ['databricks-viewer', 'databricks-operator', 'databricks-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'databricks.write.approval',
      description: 'Any write into Databricks requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['databricks.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['databricks-operator', 'databricks-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'databricks.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['databricks.*'],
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
