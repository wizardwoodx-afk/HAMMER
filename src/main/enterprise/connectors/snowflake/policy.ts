/**
 * SelfImpulse Enterprise Agent Platform — Connector: Snowflake
 *
 * Baseline RBAC/ABAC policy pack for the Snowflake connector.
 *
 * Category: Data & Streaming
 * Governed structured retrieval and analytics queries.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Snowflake. */
export const SNOWFLAKE_ROLES = ['snowflake-viewer', 'snowflake-operator', 'snowflake-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildSnowflakePolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'snowflake.snowflake_table.viewer.read',
      description: 'Viewers may read SnowflakeTable records',
      effect: 'allow-with-obligations',
      tools: ['snowflake.snowflake_table.*'],
      actions: ['read'],
      roles: ['snowflake-viewer', 'snowflake-operator', 'snowflake-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'snowflake.query.viewer.read',
      description: 'Viewers may read Query records',
      effect: 'allow-with-obligations',
      tools: ['snowflake.query.*'],
      actions: ['read'],
      roles: ['snowflake-viewer', 'snowflake-operator', 'snowflake-admin'],
      allowedFields: null,
      dataClasses: ['financial'],
      obligations: ['log-every-call', 'mask-fields:creditsUsed'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'snowflake.write.approval',
      description: 'Any write into Snowflake requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['snowflake.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['snowflake-operator', 'snowflake-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'snowflake.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['snowflake.*'],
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
