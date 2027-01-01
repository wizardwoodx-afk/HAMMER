/**
 * SelfImpulse Enterprise Agent Platform — Connector: SAP ERP
 *
 * Baseline RBAC/ABAC policy pack for the SAP ERP connector.
 *
 * Category: ERP & Finance
 * Financial and back-office operations: invoice matching, continuous ledger reconciliation, work-order approvals.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to SAP ERP. */
export const SAP_ROLES = ['sap-viewer', 'sap-operator', 'sap-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildSapPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'sap.invoice.viewer.read',
      description: 'Viewers may read Invoice records',
      effect: 'allow-with-obligations',
      tools: ['sap.invoice.*'],
      actions: ['read'],
      roles: ['sap-viewer', 'sap-operator', 'sap-admin'],
      allowedFields: null,
      dataClasses: ['financial'],
      obligations: ['log-every-call', 'mask-fields:amount'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'sap.purchase_order.viewer.read',
      description: 'Viewers may read PurchaseOrder records',
      effect: 'allow-with-obligations',
      tools: ['sap.purchase_order.*'],
      actions: ['read'],
      roles: ['sap-viewer', 'sap-operator', 'sap-admin'],
      allowedFields: null,
      dataClasses: ['financial'],
      obligations: ['log-every-call', 'mask-fields:orderedAmount,deliveredAmount,invoicedAmount'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'sap.journal_entry.viewer.read',
      description: 'Viewers may read JournalEntry records',
      effect: 'allow-with-obligations',
      tools: ['sap.journal_entry.*'],
      actions: ['read'],
      roles: ['sap-viewer', 'sap-operator', 'sap-admin'],
      allowedFields: null,
      dataClasses: ['financial'],
      obligations: ['log-every-call', 'mask-fields:debit,credit'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'sap.supplier.viewer.read',
      description: 'Viewers may read Supplier records',
      effect: 'allow-with-obligations',
      tools: ['sap.supplier.*'],
      actions: ['read'],
      roles: ['sap-viewer', 'sap-operator', 'sap-admin'],
      allowedFields: null,
      dataClasses: ['financial'],
      obligations: ['log-every-call', 'mask-fields:taxId,bankIban'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'sap.write.approval',
      description: 'Any write into SAP ERP requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['sap.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['sap-operator', 'sap-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'sap.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['sap.*'],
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
