/**
 * SelfImpulse Enterprise Agent Platform — Connector: Microsoft Fabric
 *
 * Baseline RBAC/ABAC policy pack for the Microsoft Fabric connector.
 *
 * Category: Data & Streaming
 * OneLake data items, capacity usage, workspaces.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to Microsoft Fabric. */
export const MSFABRIC_ROLES = ['fabric-viewer', 'fabric-operator', 'fabric-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildMsFabricPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'msFabric.workspace.viewer.read',
      description: 'Viewers may read Workspace records',
      effect: 'allow-with-obligations',
      tools: ['msFabric.workspace.*'],
      actions: ['read'],
      roles: ['fabric-viewer', 'fabric-operator', 'fabric-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'msFabric.data_item.viewer.read',
      description: 'Viewers may read DataItem records',
      effect: 'allow-with-obligations',
      tools: ['msFabric.data_item.*'],
      actions: ['read'],
      roles: ['fabric-viewer', 'fabric-operator', 'fabric-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'msFabric.write.approval',
      description: 'Any write into Microsoft Fabric requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['msFabric.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['fabric-operator', 'fabric-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'msFabric.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['msFabric.*'],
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
