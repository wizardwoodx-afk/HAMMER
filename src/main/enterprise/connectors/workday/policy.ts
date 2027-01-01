/**
 * SelfImpulse Enterprise Agent Platform — Connector: Workday
 *
 * Baseline RBAC/ABAC policy pack for the Workday connector.
 *
 * Category: HR & Legal
 * Onboarding/offboarding automation, position management, candidate screening support.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Workday. */
export const WORKDAY_ROLES = ['workday-viewer', 'workday-operator', 'workday-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildWorkdayPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'workday.worker.viewer.read',
      description: 'Viewers may read Worker records',
      effect: 'allow-with-obligations',
      tools: ['workday.worker.*'],
      actions: ['read'],
      roles: ['workday-viewer', 'workday-operator', 'workday-admin'],
      allowedFields: null,
      dataClasses: ['pii'],
      obligations: ['log-every-call', 'mask-fields:legalName,email,managerId'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'workday.position.viewer.read',
      description: 'Viewers may read Position records',
      effect: 'allow-with-obligations',
      tools: ['workday.position.*'],
      actions: ['read'],
      roles: ['workday-viewer', 'workday-operator', 'workday-admin'],
      allowedFields: null,
      dataClasses: ['pii'],
      obligations: ['log-every-call', 'mask-fields:hiringManager'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'workday.write.approval',
      description: 'Any write into Workday requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['workday.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['workday-operator', 'workday-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'workday.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['workday.*'],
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
