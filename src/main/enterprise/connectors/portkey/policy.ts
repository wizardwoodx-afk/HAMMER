/**
 * SelfImpulse Enterprise Agent Platform — Connector: Portkey
 *
 * Baseline RBAC/ABAC policy pack for the Portkey connector.
 *
 * Category: MCP Gateways
 * AI gateway: caching, fallbacks, guardrails, per-tool observability.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Portkey. */
export const PORTKEY_ROLES = ['portkey-viewer', 'portkey-operator', 'portkey-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildPortkeyPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'portkey.portkey_route.viewer.read',
      description: 'Viewers may read PortkeyRoute records',
      effect: 'allow-with-obligations',
      tools: ['portkey.portkey_route.*'],
      actions: ['read'],
      roles: ['portkey-viewer', 'portkey-operator', 'portkey-admin'],
      allowedFields: null,
      dataClasses: ['confidential'],
      obligations: ['log-every-call', 'mask-fields:guardrails'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'portkey.cache_entry.viewer.read',
      description: 'Viewers may read CacheEntry records',
      effect: 'allow-with-obligations',
      tools: ['portkey.cache_entry.*'],
      actions: ['read'],
      roles: ['portkey-viewer', 'portkey-operator', 'portkey-admin'],
      allowedFields: null,
      dataClasses: ['financial'],
      obligations: ['log-every-call', 'mask-fields:savedUsd'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'portkey.write.approval',
      description: 'Any write into Portkey requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['portkey.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['portkey-operator', 'portkey-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'portkey.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['portkey.*'],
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
