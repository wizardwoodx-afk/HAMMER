/**
 * SelfImpulse Enterprise Agent Platform — Connector: Teradata
 *
 * Baseline RBAC/ABAC policy pack for the Teradata connector.
 *
 * Category: Data & Streaming
 * Enterprise data warehouse queries and workload management.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Teradata. */
export const TERADATA_ROLES = ['teradata-viewer', 'teradata-operator', 'teradata-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildTeradataPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'teradata.teradata_table.viewer.read',
      description: 'Viewers may read TeradataTable records',
      effect: 'allow-with-obligations',
      tools: ['teradata.teradata_table.*'],
      actions: ['read'],
      roles: ['teradata-viewer', 'teradata-operator', 'teradata-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'teradata.workload_rule.viewer.read',
      description: 'Viewers may read WorkloadRule records',
      effect: 'allow-with-obligations',
      tools: ['teradata.workload_rule.*'],
      actions: ['read'],
      roles: ['teradata-viewer', 'teradata-operator', 'teradata-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'teradata.write.approval',
      description: 'Any write into Teradata requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['teradata.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['teradata-operator', 'teradata-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'teradata.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['teradata.*'],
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
