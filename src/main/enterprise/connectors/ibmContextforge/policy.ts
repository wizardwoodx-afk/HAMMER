/**
 * SelfImpulse Enterprise Agent Platform — Connector: IBM ContextForge
 *
 * Baseline RBAC/ABAC policy pack for the IBM ContextForge connector.
 *
 * Category: MCP Gateways
 * Context assembly gateway feeding agents governed enterprise context.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to IBM ContextForge. */
export const IBMCONTEXTFORGE_ROLES = ['contextforge-viewer', 'contextforge-operator', 'contextforge-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildIbmContextforgePolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'ibmContextforge.context_source.viewer.read',
      description: 'Viewers may read ContextSource records',
      effect: 'allow-with-obligations',
      tools: ['ibmContextforge.context_source.*'],
      actions: ['read'],
      roles: ['contextforge-viewer', 'contextforge-operator', 'contextforge-admin'],
      allowedFields: null,
      dataClasses: ['confidential'],
      obligations: ['log-every-call', 'mask-fields:fieldPolicy'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'ibmContextforge.assembly_recipe.viewer.read',
      description: 'Viewers may read AssemblyRecipe records',
      effect: 'allow-with-obligations',
      tools: ['ibmContextforge.assembly_recipe.*'],
      actions: ['read'],
      roles: ['contextforge-viewer', 'contextforge-operator', 'contextforge-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'ibmContextforge.write.approval',
      description: 'Any write into IBM ContextForge requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['ibmContextforge.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['contextforge-operator', 'contextforge-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'ibmContextforge.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['ibmContextforge.*'],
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
