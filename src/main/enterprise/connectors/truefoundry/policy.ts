/**
 * SelfImpulse Enterprise Agent Platform — Connector: TrueFoundry
 *
 * Baseline RBAC/ABAC policy pack for the TrueFoundry connector.
 *
 * Category: MCP Gateways
 * Agent gateway for governed tool routing and audit trails.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to TrueFoundry. */
export const TRUEFOUNDRY_ROLES = ['truefoundry-viewer', 'truefoundry-operator', 'truefoundry-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildTruefoundryPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'truefoundry.agent_service.viewer.read',
      description: 'Viewers may read AgentService records',
      effect: 'allow-with-obligations',
      tools: ['truefoundry.agent_service.*'],
      actions: ['read'],
      roles: ['truefoundry-viewer', 'truefoundry-operator', 'truefoundry-admin'],
      allowedFields: null,
      dataClasses: ['credentials', 'confidential'],
      obligations: ['log-every-call', 'mask-fields:authnMode,allowedTenants'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'truefoundry.route_metric.viewer.read',
      description: 'Viewers may read RouteMetric records',
      effect: 'allow-with-obligations',
      tools: ['truefoundry.route_metric.*'],
      actions: ['read'],
      roles: ['truefoundry-viewer', 'truefoundry-operator', 'truefoundry-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'truefoundry.write.approval',
      description: 'Any write into TrueFoundry requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['truefoundry.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['truefoundry-operator', 'truefoundry-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'truefoundry.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['truefoundry.*'],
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
