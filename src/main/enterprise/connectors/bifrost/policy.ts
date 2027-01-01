/**
 * SelfImpulse Enterprise Agent Platform — Connector: Bifrost
 *
 * Baseline RBAC/ABAC policy pack for the Bifrost connector.
 *
 * Category: MCP Gateways
 * High-throughput AI gateway with OBO passthrough and RBAC.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Bifrost. */
export const BIFROST_ROLES = ['bifrost-viewer', 'bifrost-operator', 'bifrost-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildBifrostPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'bifrost.bifrost_route.viewer.read',
      description: 'Viewers may read BifrostRoute records',
      effect: 'allow-with-obligations',
      tools: ['bifrost.bifrost_route.*'],
      actions: ['read'],
      roles: ['bifrost-viewer', 'bifrost-operator', 'bifrost-admin'],
      allowedFields: null,
      dataClasses: ['confidential'],
      obligations: ['log-every-call', 'mask-fields:rbacProfile'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'bifrost.gateway_config.viewer.read',
      description: 'Viewers may read GatewayConfig records',
      effect: 'allow-with-obligations',
      tools: ['bifrost.gateway_config.*'],
      actions: ['read'],
      roles: ['bifrost-viewer', 'bifrost-operator', 'bifrost-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'bifrost.write.approval',
      description: 'Any write into Bifrost requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['bifrost.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['bifrost-operator', 'bifrost-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'bifrost.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['bifrost.*'],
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
