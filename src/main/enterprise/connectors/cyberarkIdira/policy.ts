/**
 * SelfImpulse Enterprise Agent Platform — Connector: CyberArk (Idira)
 *
 * Baseline RBAC/ABAC policy pack for the CyberArk (Idira) connector.
 *
 * Category: Identity & NHI
 * Machine identity security: secrets, standing privilege elimination.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to CyberArk (Idira). */
export const CYBERARKIDIRA_ROLES = ['idira-viewer', 'idira-operator', 'idira-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildCyberarkIdiraPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'cyberarkIdira.safe.viewer.read',
      description: 'Viewers may read Safe records',
      effect: 'allow-with-obligations',
      tools: ['cyberarkIdira.safe.*'],
      actions: ['read'],
      roles: ['idira-viewer', 'idira-operator', 'idira-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'cyberarkIdira.machine_account.viewer.read',
      description: 'Viewers may read MachineAccount records',
      effect: 'allow-with-obligations',
      tools: ['cyberarkIdira.machine_account.*'],
      actions: ['read'],
      roles: ['idira-viewer', 'idira-operator', 'idira-admin'],
      allowedFields: null,
      dataClasses: ['credentials'],
      obligations: ['log-every-call', 'mask-fields:secretType'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'cyberarkIdira.write.approval',
      description: 'Any write into CyberArk (Idira) requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['cyberarkIdira.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['idira-operator', 'idira-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'cyberarkIdira.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['cyberarkIdira.*'],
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
