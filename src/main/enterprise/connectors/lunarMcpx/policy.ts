/**
 * SelfImpulse Enterprise Agent Platform — Connector: Lunar.dev MCPX
 *
 * Baseline RBAC/ABAC policy pack for the Lunar.dev MCPX connector.
 *
 * Category: MCP Gateways
 * MCP traffic management: rate limits, quotas, abuse detection.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Lunar.dev MCPX. */
export const LUNARMCPX_ROLES = ['lunar-viewer', 'lunar-operator', 'lunar-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildLunarMcpxPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'lunarMcpx.traffic_policy.viewer.read',
      description: 'Viewers may read TrafficPolicy records',
      effect: 'allow-with-obligations',
      tools: ['lunarMcpx.traffic_policy.*'],
      actions: ['read'],
      roles: ['lunar-viewer', 'lunar-operator', 'lunar-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'lunarMcpx.abuse_signal.viewer.read',
      description: 'Viewers may read AbuseSignal records',
      effect: 'allow-with-obligations',
      tools: ['lunarMcpx.abuse_signal.*'],
      actions: ['read'],
      roles: ['lunar-viewer', 'lunar-operator', 'lunar-admin'],
      allowedFields: null,
      dataClasses: ['confidential'],
      obligations: ['log-every-call', 'mask-fields:pattern'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'lunarMcpx.write.approval',
      description: 'Any write into Lunar.dev MCPX requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['lunarMcpx.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['lunar-operator', 'lunar-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'lunarMcpx.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['lunarMcpx.*'],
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
