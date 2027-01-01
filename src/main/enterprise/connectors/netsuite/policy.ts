/**
 * SelfImpulse Enterprise Agent Platform — Connector: NetSuite
 *
 * Baseline RBAC/ABAC policy pack for the NetSuite connector.
 *
 * Category: ERP & Finance
 * NetSuite cloud ERP: vendor bills, journal approvals, account reconciliation.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to NetSuite. */
export const NETSUITE_ROLES = ['netsuite-viewer', 'netsuite-operator', 'netsuite-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildNetsuitePolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'netsuite.vendor_bill.viewer.read',
      description: 'Viewers may read VendorBill records',
      effect: 'allow-with-obligations',
      tools: ['netsuite.vendor_bill.*'],
      actions: ['read'],
      roles: ['netsuite-viewer', 'netsuite-operator', 'netsuite-admin'],
      allowedFields: null,
      dataClasses: ['financial'],
      obligations: ['log-every-call', 'mask-fields:amount'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'netsuite.account_reconciliation.viewer.read',
      description: 'Viewers may read AccountReconciliation records',
      effect: 'allow-with-obligations',
      tools: ['netsuite.account_reconciliation.*'],
      actions: ['read'],
      roles: ['netsuite-viewer', 'netsuite-operator', 'netsuite-admin'],
      allowedFields: null,
      dataClasses: ['financial'],
      obligations: ['log-every-call', 'mask-fields:statementBalance,systemBalance,difference'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'netsuite.write.approval',
      description: 'Any write into NetSuite requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['netsuite.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['netsuite-operator', 'netsuite-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'netsuite.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['netsuite.*'],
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
