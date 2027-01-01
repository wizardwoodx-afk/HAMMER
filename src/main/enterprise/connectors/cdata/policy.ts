/**
 * SelfImpulse Enterprise Agent Platform — Connector: CData Connect AI
 *
 * Baseline RBAC/ABAC policy pack for the CData Connect AI connector.
 *
 * Category: MCP Gateways
 * Governed MCP gateway: live enterprise sources without data replication.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to CData Connect AI. */
export const CDATA_ROLES = ['cdata-viewer', 'cdata-operator', 'cdata-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildCdataPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'cdata.connection.viewer.read',
      description: 'Viewers may read Connection records',
      effect: 'allow-with-obligations',
      tools: ['cdata.connection.*'],
      actions: ['read'],
      roles: ['cdata-viewer', 'cdata-operator', 'cdata-admin'],
      allowedFields: null,
      dataClasses: ['credentials', 'confidential'],
      obligations: ['log-every-call', 'mask-fields:authMode,scope'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'cdata.virtual_tool.viewer.read',
      description: 'Viewers may read VirtualTool records',
      effect: 'allow-with-obligations',
      tools: ['cdata.virtual_tool.*'],
      actions: ['read'],
      roles: ['cdata-viewer', 'cdata-operator', 'cdata-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'cdata.write.approval',
      description: 'Any write into CData Connect AI requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['cdata.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['cdata-operator', 'cdata-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'cdata.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['cdata.*'],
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
