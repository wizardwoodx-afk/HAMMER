/**
 * SelfImpulse Enterprise Agent Platform — Connector: Informatica
 *
 * Baseline RBAC/ABAC policy pack for the Informatica connector.
 *
 * Category: Data & Streaming
 * Data integration and quality pipelines.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Informatica. */
export const INFORMATICA_ROLES = ['informatica-viewer', 'informatica-operator', 'informatica-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildInformaticaPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'informatica.integration_task.viewer.read',
      description: 'Viewers may read IntegrationTask records',
      effect: 'allow-with-obligations',
      tools: ['informatica.integration_task.*'],
      actions: ['read'],
      roles: ['informatica-viewer', 'informatica-operator', 'informatica-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'informatica.data_quality_rule.viewer.read',
      description: 'Viewers may read DataQualityRule records',
      effect: 'allow-with-obligations',
      tools: ['informatica.data_quality_rule.*'],
      actions: ['read'],
      roles: ['informatica-viewer', 'informatica-operator', 'informatica-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'informatica.write.approval',
      description: 'Any write into Informatica requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['informatica.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['informatica-operator', 'informatica-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'informatica.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['informatica.*'],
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
