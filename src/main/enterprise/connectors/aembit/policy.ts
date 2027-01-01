/**
 * SelfImpulse Enterprise Agent Platform — Connector: Aembit
 *
 * Baseline RBAC/ABAC policy pack for the Aembit connector.
 *
 * Category: Identity & NHI
 * Workload identity and access management: client-side policy enforcement for agents.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Aembit. */
export const AEMBIT_ROLES = ['aembit-viewer', 'aembit-operator', 'aembit-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildAembitPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'aembit.workload.viewer.read',
      description: 'Viewers may read Workload records',
      effect: 'allow-with-obligations',
      tools: ['aembit.workload.*'],
      actions: ['read'],
      roles: ['aembit-viewer', 'aembit-operator', 'aembit-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'aembit.access_policy.viewer.read',
      description: 'Viewers may read AccessPolicy records',
      effect: 'allow-with-obligations',
      tools: ['aembit.access_policy.*'],
      actions: ['read'],
      roles: ['aembit-viewer', 'aembit-operator', 'aembit-admin'],
      allowedFields: null,
      dataClasses: ['confidential'],
      obligations: ['log-every-call', 'mask-fields:conditions'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'aembit.write.approval',
      description: 'Any write into Aembit requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['aembit.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['aembit-operator', 'aembit-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'aembit.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['aembit.*'],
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
