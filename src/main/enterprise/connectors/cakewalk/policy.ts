/**
 * SelfImpulse Enterprise Agent Platform — Connector: Cakewalk (agent access governance)
 *
 * Baseline RBAC/ABAC policy pack for the Cakewalk (agent access governance) connector.
 *
 * Category: Identity & NHI
 * Agent access governance: agent-to-app authorization policies and anomaly detection.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Cakewalk (agent access governance). */
export const CAKEWALK_ROLES = ['cakewalk-viewer', 'cakewalk-operator', 'cakewalk-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildCakewalkPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'cakewalk.agent_policy.viewer.read',
      description: 'Viewers may read AgentPolicy records',
      effect: 'allow-with-obligations',
      tools: ['cakewalk.agent_policy.*'],
      actions: ['read'],
      roles: ['cakewalk-viewer', 'cakewalk-operator', 'cakewalk-admin'],
      allowedFields: null,
      dataClasses: ['confidential'],
      obligations: ['log-every-call', 'mask-fields:allowedActions,deniedActions'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'cakewalk.access_event.viewer.read',
      description: 'Viewers may read AccessEvent records',
      effect: 'allow-with-obligations',
      tools: ['cakewalk.access_event.*'],
      actions: ['read'],
      roles: ['cakewalk-viewer', 'cakewalk-operator', 'cakewalk-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'cakewalk.write.approval',
      description: 'Any write into Cakewalk (agent access governance) requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['cakewalk.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['cakewalk-operator', 'cakewalk-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'cakewalk.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['cakewalk.*'],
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
